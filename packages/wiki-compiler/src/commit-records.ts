// 改 records/ 都从这里进：先还原上次没有生效的改动，再往下做。人工处理时，写文件、发布和处理结果一起生效，不成功就还原

import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { BusyError, collectionSchema, type Db, describeError, UserError, withFetchLock } from '@mech-design/server';
import { eq, sql } from 'drizzle-orm';
import { checkLibrary } from './check.ts';
import { type Changes, readGood, tryChanges, write } from './family-records.ts';
import { readLibrary } from './library.ts';
import { writeWhole } from './sources/page-fetcher.ts';
import { importLibrary, StalePages } from './sync-index.ts';
import { pageChanges, withPages } from './weaver-linter.ts';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Place = { db: Db; root: string };
type Held = Place & { alive: () => void };
interface Commit<T> {
  /** 在动文件以前做的：记下处理结果、排上任务等。返回 null 表示没有这一条，不再往下做 */
  settle: (tx: Tx) => Promise<T | null>;
  /** 出错时的说法：在做什么；没有动过时哪些没有改动；还原后的状态 */
  words: { action: string; untouched: string; still?: string };
}
const { recordsCommits } = collectionSchema;
const LOCK = sql`select pg_advisory_xact_lock(hashtext('mech-design:commit-records'))`;
/** 发布前的内容放在这里，供人对照；不进 Git */
const KEPT = 'private/before-publish';

/** 文件没能还原，须人处理 */
class NotRestored extends UserError {}

/** 文件名逐字相同才算有：有的文件系统不分大小写，改名后按旧名也能读到新文件 */
const contentOf = (root: string, file: string) => {
  const path = join(root, file);
  return existsSync(path) && readdirSync(dirname(path)).some((n) => n.normalize('NFC') === basename(file).normalize('NFC')) ? readFileSync(path, 'utf8') : null;
};

/** 删去空目录，连同因此变空的上级。只剩访达留下的 .DS_Store 也算空 */
function removeEmpty(root: string, dir: string): void {
  if (dir === '.') return;
  const path = join(root, dir);
  if (existsSync(path)) {
    if (readdirSync(path).some((n) => n !== '.DS_Store')) return;
    rmSync(join(path, '.DS_Store'), { force: true });
    rmdirSync(path);
  }
  removeEmpty(root, dirname(dir));
}

/** 把文件还原成原内容。现在的内容既不是原来的也不是写入的，就是有人改过，一个文件也不动 */
function restore(root: string, files: collectionSchema.FileChange[]): void {
  const now = files.map((f) => ({ ...f, now: contentOf(root, f.file) }));
  const edited = now.filter((f) => f.now !== f.before && f.now !== f.after);
  if (edited.length) {
    for (const { file, before } of edited) if (before !== null) writeWhole(join(root, KEPT, file), before);
    throw new NotRestored(`${edited.map((f) => f.file).join('、')} 没能还原：上次写入没有生效，之后又有人改过，所以没有覆盖。请先另存自己的改动，再${edited.some((f) => f.before !== null) ? `用 ${KEPT}/ 里的同名文件换回发布前的内容` : '删掉这个文件'}${edited.some((f) => f.before !== null) && edited.some((f) => f.before === null) ? '（那里没有的，删掉原文件）' : ''}，然后重试。处理好以前不能发布，也不能改动记录`);
  }
  try {
    write(root, new Map(now.filter((f) => f.now !== f.before).map((f) => [f.file, f.before])));
    // 写到一半时中断留下的
    for (const { file } of files) rmSync(join(root, `${file}.part`), { force: true });
    // 新家族的目录空着，读取时会当成缺了记录
    for (const { file, before } of files) if (before === null) removeEmpty(root, dirname(file));
    rmSync(join(root, KEPT), { recursive: true, force: true });
  } catch (e) {
    console.error(e);
    throw new NotRestored(`${files.map((f) => f.file).join('、')} 没能还原，里面可能还是没有生效的内容。请排除启动门户的窗口里的报错后再试，下次操作时会先还原`);
  }
}

/** 还原上次没有生效的改动，须占着抓取锁。先等它的事务有结果；返回还原了哪些文件，没有要还原的返回 null */
const recoverRecords = ({ db, root }: Place): Promise<string[] | null> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(LOCK).catch((e: { cause?: { code?: string } }) => { throw e.cause?.code === '55P03' ? new BusyError('上一次改动还没有结束，请稍后再试') : e; });
    const [open] = await tx.select().from(recordsCommits);
    if (!open) return null;
    restore(root, open.files);
    await tx.delete(recordsCommits);
    return open.files.map((f) => f.file);
  });

/** 占着抓取锁读取、改动或发布 records/，先还原上次没有生效的改动。客户数据库没有采集环境的表，也不改记录，直接运行。锁被占用时最多等 waitMs 毫秒 */
export async function withRecords<T>(place: Place, run: (alive: () => void) => Promise<T>, waitMs = 0): Promise<T> {
  const { rows } = await place.db.execute<{ found: boolean }>(sql`select to_regclass('records_commits') is not null as found`);
  if (!rows[0]!.found) return run(() => {});
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await withFetchLock(place.db, async (alive) => {
        const restored = await recoverRecords(place);
        if (restored?.length) console.log(`上次写入中断、没有生效，已还原 ${restored.join('、')}`);
        alive();
        return run(alive);
      });
    } catch (e) {
      if (!(e instanceof BusyError) || Date.now() >= until) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** 启动门户和 records:import 用：检查通过就整体导入，否则 result 为 null */
export const importRecords = (place: Place) =>
  withRecords(place, async () => {
    const library = readLibrary(place.root);
    const issues = checkLibrary(library);
    return { library, issues, result: issues.some((i) => i.level === 'error') ? null : await importLibrary(place.db, library) };
  }, 10_000);

/** 写进去通不过检查的，不保存 */
export function mustPass(root: string, changes: Changes): void {
  const errors = changes.size ? tryChanges(root, changes) : [];
  if (errors.length) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
}

/** 写入记录和因此变化的页面，以后再发布；人改过的页面不动，仍为过期。须在 withRecords 里调用，changes 须已通过检查 */
export async function writeRecords(place: Held, changes: Changes): Promise<void> {
  await commit(place, changes, { settle: async () => ({}), words: { action: '写入', untouched: '记录没有改动' } }, '写入', async () => {});
}

/** 重新生成过期的页面并发布，返回有几页 */
export const rebuildPages = (place: Place): Promise<{ pages: number }> =>
  withRecords(place, async (alive) => {
    const library = readGood(place.root);
    const changes = pageChanges(library);
    if (changes.size) await commitRecords({ ...place, alive }, changes, { settle: async () => ({}), words: { action: '重新生成', untouched: '页面没有改动' } });
    else await importLibrary(place.db, library);
    return { pages: changes.size };
  });

/** 须在 withRecords 里调用，changes 须已通过检查；因此变化的页面一起写入，随后发布。noStale 用于生成版本：写入期间有页面过期的，不发布 */
export const commitRecords = <T>(place: Held, changes: Changes, options: Commit<T> & { noStale?: boolean; onPublished?: (stale: string[]) => void }): Promise<T | null> =>
  commit(place, changes, options, '发布', async (tx) => {
    const { stale } = await importLibrary(tx, readLibrary(place.root), { noStale: options.noStale });
    options.onPublished?.(stale);
  });

/** 上次的内容还没有还原，不能再写 */
export const isBlocked = async (db: Db): Promise<boolean> => (await db.$count(recordsCommits)) > 0;

/**
 * 写文件，并与 settle、publish 同成同败。各文件改动前的内容另用一个连接先存下，在同一事务里删掉：
 * 出错的当场还原，进程中断的由下一次 withRecords 还原。事务一直占着 LOCK，抓取锁断开后别的进程也要等它有结果。
 * 还原不了，或不知道有没有生效的，如实说明
 */
async function commit<T>({ db, root, alive }: Held, changes: Changes, { settle, words }: Commit<T>, verb: '发布' | '写入', publish: (tx: Tx) => Promise<void>): Promise<T | null> {
  const { action, untouched, still = '' } = words;
  let opened = false;
  let written: { result: T } | undefined;
  try {
    const all = withPages(root, changes);
    return await db.transaction(async (tx) => {
      await tx.execute(LOCK);
      const [left] = await tx.select().from(recordsCommits);
      if (left) throw new UserError(`没有${verb}：上次没有生效的内容还没有还原（${left.files.map((f) => f.file).join('、')}），请先处理好`);
      const result = await settle(tx);
      if (result === null) return null;
      alive();
      opened = true;
      const files = [...all].map(([file, after]) => ({ file, before: contentOf(root, file), after }));
      const [open] = await db.insert(recordsCommits).values({ files }).returning();
      const { rowCount } = await tx.delete(recordsCommits).where(eq(recordsCommits.token, open!.token));
      if (!rowCount) throw new Error('没有记下正在写入的改动');
      alive();
      write(root, all);
      written = { result };
      alive();
      await publish(tx);
      return result;
    });
  } catch (e) {
    if (!opened && e instanceof UserError) throw e;
    if (!(e instanceof UserError)) console.error(describeError(e));
    if (!opened) throw new UserError(`没有${verb}成功，${untouched}。请排除启动门户的窗口里的报错后再试`);
    let restored: string[] | null;
    try {
      alive();
      restored = await recoverRecords({ db, root });
      // 锁断开过的，可能是别人还原的，不能当成已经生效
      alive();
    } catch (failure) {
      if (failure instanceof NotRestored) throw new UserError(`没有${verb}成功${still}，但 ${failure.message}`);
      // 还没有写就停下的，说原来的原因
      if (!written && e instanceof UserError) throw e;
      console.error(describeError(failure));
      throw new UserError(`数据库连接中断，不知道这次${action}有没有生效。恢复后请刷新页面，以页面显示的为准；没有生效的，下次操作前会自动还原记录`);
    }
    if (written && !restored) return written.result;
    if (e instanceof StalePages) throw e;
    if (e instanceof UserError) throw new UserError(`没有${verb}成功，记录已还原${still}。${e.message}`);
    if (!written) throw new UserError(`没有${verb}成功，${untouched}。请排除启动门户的窗口里的报错后再试`);
    throw new UserError(`没有${verb}成功，记录已还原${still}。请排除启动门户的窗口里的报错后再试`);
  }
}
