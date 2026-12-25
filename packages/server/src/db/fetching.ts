// 抓取的限速、暂停、原件索引和重试时间，都记在库里：各进程共用，重启后接着算

import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { type Db, UserError } from './client.ts';
import { dataSources, fetchAttempts, pendingFetches, rawFiles, unplacedFamilies } from './collection-schema.ts';
import { JOB_LOCK, requeueInterrupted } from './jobs.ts';

export type FetchSource = Pick<typeof dataSources.$inferSelect, 'id' | 'name' | 'url' | 'intervalSeconds' | 'retries'>;

/** 启用的数据源，按登记顺序 */
export async function patentSources(db: Db): Promise<FetchSource[]> {
  const rows = await db.select().from(dataSources).where(eq(dataSources.state, 'enabled')).orderBy(asc(dataSources.id));
  if (!rows.length) throw new UserError('没有启用的数据源，请先在“数据源”页启用');
  return rows;
}

/** 排到下一次可以请求的时间，返回还要等多少毫秒；数据源正在暂停时返回暂停到何时 */
export async function reserveFetch(db: Db, sourceId: number): Promise<{ waitMs: number } | { pausedUntil: Date }> {
  const { rows } = await db.execute<{ wait: string }>(sql`
    update data_sources set next_fetch_at = greatest(next_fetch_at, clock_timestamp()) + interval_seconds * interval '1 second'
    where id = ${sourceId} and (paused_until is null or paused_until <= clock_timestamp())
    returning greatest(0, extract(epoch from next_fetch_at - interval_seconds * interval '1 second' - clock_timestamp()) * 1000) as wait`);
  if (rows[0]) return { waitMs: Math.ceil(Number(rows[0].wait)) };
  const [row] = await db.select({ pausedUntil: dataSources.pausedUntil }).from(dataSources).where(eq(dataSources.id, sourceId));
  if (!row?.pausedUntil) throw new UserError('没有这个数据源');
  return { pausedUntil: row.pausedUntil };
}

export async function pauseSource(db: Db, sourceId: number, seconds: number): Promise<Date> {
  const [row] = await db.update(dataSources).set({ pausedUntil: sql`clock_timestamp() + ${seconds} * interval '1 second'` }).where(eq(dataSources.id, sourceId)).returning();
  return row!.pausedUntil!;
}

export const logFetch = (db: Db, attempt: typeof fetchAttempts.$inferInsert) => db.insert(fetchAttempts).values(attempt);

/** 最近存下的原件，新的在前 */
export const findRaw = (db: Db, publication: string, language: string, sourceId: number) =>
  db.select({ path: rawFiles.path, url: rawFiles.url, contentHash: rawFiles.contentHash, checkedAt: rawFiles.checkedAt })
    .from(rawFiles)
    .where(and(eq(rawFiles.publication, publication), eq(rawFiles.language, language), eq(rawFiles.sourceId, sourceId)))
    .orderBy(desc(rawFiles.checkedAt));

export const saveRaw = (db: Db, file: typeof rawFiles.$inferInsert) =>
  db.insert(rawFiles).values(file).onConflictDoUpdate({ target: rawFiles.path, set: { checkedAt: sql`now()` } });

/** 别的操作正占着锁，过一会儿再来就行 */
export class BusyError extends UserError {}

const LOCK = "hashtext('mech-design:fetch')";
/** 抓取和改动 records/ 的操作，同一时间只允许一个；run 结束或进程退出后自动放开。锁随连接断开而失效，run 每次取页和写入前须调用 alive，失效就中止 */
export async function withFetchLock<T>(db: Db, run: (alive: () => void) => Promise<T>): Promise<T> {
  const client = await (db as Db & { $client: Pool }).$client.connect();
  let lost = false;
  // 借出的连接没有监听时，数据库重启会让整个进程退出
  const onError = () => { lost = true; };
  client.on('error', onError);
  const alive = () => { if (lost) throw new UserError('数据库连接断开，操作已中止，请在数据库恢复后再试'); };
  let locked = false;
  try {
    locked = (await client.query<{ ok: boolean }>(`select pg_try_advisory_lock(${LOCK}) as ok`)).rows[0]!.ok;
    if (!locked) throw new BusyError('正在抓取或改动记录，请等它结束后再试');
    await requeueInterrupted(db);
    return await run(alive);
  } catch (e) {
    // 已经写明原因的照原样给出，如“记录已改好，但没有发布”
    if (!(e instanceof UserError)) alive();
    throw e;
  } finally {
    if (locked && !lost) await client.query(`select pg_advisory_unlock(${LOCK})`).catch(onError);
    if (!lost) client.off('error', onError);
    client.release(lost);
  }
}

/** 等别的操作让出抓取锁，每秒试一次，次数用完仍抛出 BusyError */
export async function waitForFetchLock<T>(db: Db, run: (alive: () => void) => Promise<T>, tries: number): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await withFetchLock(db, run);
    } catch (e) {
      if (!(e instanceof BusyError) || n >= tries) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/** 占住一个任务，让出抓取锁以后别的操作不会把它当作中断。须在占着抓取锁时调用；进程退出后自动放开。锁随连接断开而失效，失效后 alive 抛错 */
export async function holdJob(db: Db, jobId: number): Promise<{ alive: () => void; release: () => Promise<void> }> {
  const client = await (db as Db & { $client: Pool }).$client.connect();
  let lost = false;
  const onError = () => { lost = true; };
  client.on('error', onError);
  const release = async () => {
    if (!lost) await client.query('select pg_advisory_unlock($1, $2)', [JOB_LOCK, jobId]).catch(onError);
    if (!lost) client.off('error', onError);
    client.release(lost);
  };
  try {
    const { rows } = await client.query<{ ok: boolean }>('select pg_try_advisory_lock($1, $2) as ok', [JOB_LOCK, jobId]);
    if (!rows[0]!.ok) throw new BusyError('这个任务正在别处运行');
  } catch (e) {
    if (e instanceof BusyError) client.off('error', onError);
    client.release(!(e instanceof BusyError));
    throw e;
  }
  return { alive: () => { if (lost) throw new UserError('数据库连接断开，操作已中止，请在数据库恢复后再试'); }, release };
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 网络问题隔几分钟再试；页面上确实没有的，隔天再看 */
export const retryDelay = (failures: number, transient: boolean): number => {
  const steps = transient ? [10 * MINUTE, HOUR, 6 * HOUR, DAY] : [DAY, 7 * DAY];
  return steps[Math.min(failures, steps.length) - 1]!;
};

/** 记下这次没取全的，并算出下次何时再试；取到的删掉 */
export async function settlePending(db: Db, outcome: { done: string[]; missing: { publication: string; reason: string; transient: boolean }[] }) {
  if (outcome.done.length) await db.delete(pendingFetches).where(inArray(pendingFetches.publication, outcome.done));
  for (const { publication, reason, transient } of outcome.missing) {
    const [old] = await db.select().from(pendingFetches).where(eq(pendingFetches.publication, publication));
    const failures = (old?.failures ?? 0) + 1;
    const values = { failures, reason, triedAt: sql`now()`, nextTryAt: sql`now() + ${retryDelay(failures, transient)} * interval '1 second'` };
    await db.insert(pendingFetches).values({ publication, ...values } as never).onConflictDoUpdate({ target: pendingFetches.publication, set: values });
  }
}

/** 清掉不再缺的；wanted 须是全库还缺的 */
export const prunePending = (db: Db, wanted: string[]) => db.delete(pendingFetches).where(wanted.length ? notInArray(pendingFetches.publication, wanted) : sql`true`);
/** 从还缺的专利里挑出到时间该重试的 */
export async function duePublications(db: Db, wanted: string[]): Promise<string[]> {
  const waiting = await db.select({ publication: pendingFetches.publication }).from(pendingFetches).where(sql`${pendingFetches.nextTryAt} > now()`);
  const later = new Set(waiting.map((w) => w.publication));
  return wanted.filter((p) => !later.has(p));
}

export const listPending = (db: Db) => db.select().from(pendingFetches).orderBy(asc(pendingFetches.nextTryAt));

type Unplaced = Omit<typeof unplacedFamilies.$inferInsert, 'heldAt'>;
const overlapping = (publications: string[]) => sql`${unplacedFamilies.publications} ?| array[${sql.join(publications.map((p) => sql`${p}`), sql`, `)}]::text[]`;
/** 家族写入 records/ 后，不再等待选定部位 */
export const clearUnplaced = (db: Pick<Db, 'delete'>, publications: string[]) => db.delete(unplacedFamilies).where(overlapping(publications));
/** 同一家族从另一件抓取时编号可能不同，以公开号为准 */
export const holdUnplaced = (db: Db, family: Unplaced) =>
  db.transaction(async (tx) => {
    await clearUnplaced(tx, family.publications);
    await tx.insert(unplacedFamilies).values(family);
  });
export const listUnplaced = (db: Db) => db.select().from(unplacedFamilies).orderBy(asc(unplacedFamilies.heldAt));
export const countUnplaced = (db: Db, domain: string) => db.$count(unplacedFamilies, eq(unplacedFamilies.domainId, domain));
