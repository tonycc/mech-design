// 知识正本的存取。改记录都从这里写：核对其间没有别的改动，记录、修改历史、查询用的表和处理结果在同一事务里写入，不成功就都不写

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BusyError, type Db, describeError, forgetScannedTerms, schema, UserError, withFetchLock } from '@mech-design/server';
import { and, eq, sql } from 'drizzle-orm';
import { applyChanges, buildLibrary, errorsIn, listErrors } from './build-library.ts';
import type { Library } from './library.ts';
import { type Changes, recordKey, sameRecord, type StoredRecord } from './records.ts';
import { deriveTables, type Tx } from './sync-index.ts';

export type { Tx };
/** root 是原件所在的目录 */
export interface Place { db: Db; root: string }
/** 记入修改历史：谁在做什么，由哪个任务做，随哪一版发布 */
export interface Origin { action: string | ((key: string) => string); by?: string | undefined; jobId?: number | undefined; version?: number | undefined }
type Held = Place & { alive: () => void };
const { libraryRecords, libraryHistory, libraryState } = schema;
const CHUNK = 200;
const LOCK = sql`select pg_advisory_xact_lock(hashtext('mech-design:import'))`;

/** 数据库里现在的全部记录。还没有写入过任何内容的，revision 为 0 */
export async function loadLibrary({ db, root }: { db: Db | Tx; root: string }): Promise<Library> {
  const read = async (tx: Tx): Promise<Library> => {
    const [state] = await tx.select().from(libraryState);
    const rows = await tx.select({ kind: libraryRecords.kind, id: libraryRecords.id, domainId: libraryRecords.domainId, content: libraryRecords.content }).from(libraryRecords);
    return { ...buildLibrary(root, rows), revision: state?.revision ?? 0 };
  };
  // 两次查询须是同一时刻的；已在事务里的，由调用方占着 LOCK
  return 'rollback' in db ? read(db) : db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
/** 记录本来就不合格时不往下做：反正写不进去 */
export async function loadGood(place: { db: Db | Tx; root: string }): Promise<Library> {
  const library = await loadLibrary(place);
  const errors = errorsIn(library);
  if (errors.length) throw new UserError(`现有记录有 ${errors.length} 处不合格，请先改好：\n${listErrors(errors)}`);
  return library;
}

/** 占着抓取锁读取和改动记录，其间别处不会改动。没有采集用的表时没有这把锁，直接运行。锁被占用时最多等 waitMs 毫秒 */
export async function withRecords<T>(db: Db, run: (alive: () => void) => Promise<T>, waitMs = 0): Promise<T> {
  const { rows } = await db.execute<{ found: boolean }>(sql`select to_regclass('ingest_jobs') is not null as found`);
  if (!rows[0]!.found) return run(() => {});
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await withFetchLock(db, run);
    } catch (e) {
      if (!(e instanceof BusyError) || Date.now() >= until) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** 规则变了，查询用的表须重新整理：取写成这些表的全部程序的校验值，不用人记着改版本号 */
export const rulesVersion = (): string => {
  const hash = createHash('sha256');
  for (const url of [import.meta.url, import.meta.resolve('@mech-design/shared')]) {
    const dir = dirname(fileURLToPath(url));
    for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).sort()) hash.update(file).update('\0').update(readFileSync(join(dir, file))).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
};

/** 其间有别的改动，没有写入 */
class Outdated extends UserError {}

/** 写入有变化的记录并记下历史，返回写了几条 */
async function writeRows(tx: Tx, now: ReadonlyMap<string, StoredRecord>, changes: Changes, revision: number, { action, by, jobId, version }: Origin): Promise<number> {
  const changed = [...changes].filter(([key, next]) => (next ? !sameRecord(now.get(key), next) : now.has(key)));
  const written = changed.flatMap(([, next]) => next ?? []);
  for (const [key, next] of changed) {
    if (next) continue;
    const { kind, id } = now.get(key)!;
    await tx.delete(libraryRecords).where(and(eq(libraryRecords.kind, kind), eq(libraryRecords.id, id)));
  }
  for (let i = 0; i < written.length; i += CHUNK) {
    await tx.insert(libraryRecords).values(written.slice(i, i + CHUNK)).onConflictDoUpdate({
      target: [libraryRecords.kind, libraryRecords.id], set: { domainId: sql`excluded.domain_id`, content: sql`excluded.content`, updatedAt: sql`now()` },
    });
  }
  for (const [key, next] of changed) {
    const before = now.get(key);
    if (before?.kind !== 'domain') continue;
    const names = (r: StoredRecord | null) => ((r?.content as { structure_terms?: { name: string }[] } | undefined)?.structure_terms ?? []).map((t) => t.name);
    const left = new Set(names(next));
    // 删去的用语以后再出现，要重新找有没有相同的
    await forgetScannedTerms(tx, before.id, names(before).filter((n) => !left.has(n)));
  }
  const history = changed.map(([key, next]) => {
    const { kind, id, domainId } = next ?? now.get(key)!;
    return { revision, kind, recordId: id, domainId, content: next?.content ?? null, action: typeof action === 'string' ? action : action(key), by: by ?? null, jobId: jobId ?? null, version: version ?? null };
  });
  for (let i = 0; i < history.length; i += CHUNK) await tx.insert(libraryHistory).values(history.slice(i, i + CHUNK));
  return changed.length;
}

/** 须占着 LOCK。next 须已按改动整理好 */
async function save(tx: Tx, now: ReadonlyMap<string, StoredRecord>, next: Library, changes: Changes, revision: number, origin: Origin) {
  const changed = await writeRows(tx, now, changes, revision, origin);
  const result = await deriveTables(tx, next);
  const rules = rulesVersion();
  await tx.insert(libraryState).values({ revision, rules }).onConflictDoUpdate({ target: libraryState.id, set: { revision, rules } });
  return { changed, ...result };
}

export interface Imported { changed: number; written: Record<string, number>; deleted: Record<string, number> }
/** 把整套记录换成 library 里的，没有的删去。用于第一次导入和虚构数据；平时导入文件只增改，见 import-files.ts */
export const replaceLibrary = (db: Db | Tx, library: Library, origin: Origin = { action: '导入' }): Promise<Imported> =>
  db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const { records: now, revision } = await loadLibrary({ db: tx, root: library.root });
    const changes: Changes = new Map([...library.records]);
    for (const key of now.keys()) if (!library.records.has(key)) changes.set(key, null);
    // 多半是目录放错或丢失
    const hasContent = (records: ReadonlyMap<string, StoredRecord>) => [...records.values()].some((r) => r.kind !== 'domain');
    if (hasContent(now) && !hasContent(library.records)) throw new Error('没有找到任何记录，未导入');
    return save(tx, now, library, changes, revision! + 1, origin);
  });

/** 规则变了的，按现在的规则重新整理查询用的表；没有变的不动。返回整理了没有 */
export const refreshTables = (place: Place): Promise<boolean> =>
  place.db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const [state] = await tx.select().from(libraryState);
    const rules = rulesVersion();
    if (!state || state.rules === rules) return false;
    await deriveTables(tx, await loadLibrary({ db: tx, root: place.root }));
    await tx.update(libraryState).set({ rules });
    return true;
  });

interface Commit<T> extends Omit<Origin, 'action' | 'version'> {
  /** 与改动同成同败：记下处理结果、排上任务等。返回 null 表示没有这一条，不再往下做 */
  settle?: (tx: Tx) => Promise<T | null>;
  /** 记入修改历史的说法，默认与 words.action 相同；各条不同的，按记录的键取 */
  action?: Origin['action'];
  /** settle 的结果对应哪一版 */
  version?: (settled: T) => number;
  /** 出错时的说法：在做什么；哪些没有改动；接下来会怎样 */
  words: { action: string; untouched: string; still?: string };
}

/** 写入一批改动，立即生效。须在 withRecords 里调用；library 是算出这些改动时读到的，changes 须已通过检查 */
export async function commitRecords<T extends object = object>({ db, alive }: Held, library: Library, changes: Changes, { settle = async () => ({}) as T, version, words, by, jobId, action: doing = words.action }: Commit<T>): Promise<T | null> {
  const { action, untouched, still = '' } = words;
  const next = applyChanges(library, changes);
  const revision = library.revision! + (changes.size ? 1 : 0);
  let settled: T | null = null;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(LOCK);
      const [state] = await tx.select().from(libraryState);
      if ((state?.revision ?? 0) !== library.revision) throw new Outdated('其间记录有别的改动，请重试');
      settled = null;
      const result = await settle(tx);
      if (result === null) return null;
      alive();
      if (changes.size) await save(tx, library.records, next, changes, revision, { action: doing, by, jobId, version: version?.(result) });
      alive();
      settled = result;
      return result;
    });
  } catch (e) {
    if (e instanceof UserError) throw e instanceof Outdated ? new UserError(`没有${action}成功，${untouched}${still}。${e.message}`) : e;
    console.error(describeError(e));
    // 提交时断开的，可能已经生效。一直占着抓取锁，所以修订号变了就是这一次写的
    if (settled && changes.size) {
      const [state] = await db.select().from(libraryState).catch((failure: unknown) => {
        console.error(describeError(failure));
        throw new UserError(`数据库连接中断，不知道这次${action}有没有生效。恢复后请刷新页面，以页面显示的为准`);
      });
      if (state?.revision === revision) return settled;
    }
    throw new UserError(`没有${action}成功，${untouched}${still}。请排除门户日志里的报错后再试`);
  }
}

/** 任务写入记录，立即生效。action 记入修改历史 */
export async function writeRecords(place: Held, library: Library, changes: Changes, { action, jobId }: Pick<Origin, 'action' | 'jobId'>): Promise<void> {
  await commitRecords(place, library, changes, { action, jobId, words: { action: '写入', untouched: '记录没有改动' } });
}
