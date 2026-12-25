// 人工处理时改 records/：写文件、发布和处理结果一起生效，不成功就还原，并如实说明现在的状态

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, describeError, UserError } from '@mech-design/server';
import { sql } from 'drizzle-orm';
import { type Changes, tryChanges, write } from './family-records.ts';
import { readLibrary } from './library.ts';
import { importLibrary } from './sync-index.ts';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
interface Commit<T> {
  /** 在动文件以前做的：记下处理结果、排上任务等。返回 null 表示没有这一条，不再往下做 */
  settle: (tx: Tx) => Promise<T | null>;
  /** 提交时连接中断，可能已经生效：查上面的结果在不在 */
  settled: (tx: Tx, result: T) => Promise<boolean>;
  /** 出错时的说法：在做什么；没有动过时哪些没有改动；还原后的状态；不知道有没有生效时还要核对什么 */
  words: { action: string; untouched: string; still?: string; also?: string };
}
const LOCK = sql`hashtext('mech-design:commit-records')`;

/** 写进去通不过检查的，不保存 */
export function mustPass(root: string, changes: Changes): void {
  const errors = changes.size ? tryChanges(root, changes) : [];
  if (errors.length) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
}

/** 须占着抓取锁，changes 须已通过检查。还原不了，或不知道有没有生效的，如实说明 */
export async function commitRecords<T>({ db, root, alive }: { db: Db; root: string; alive: () => void }, changes: Changes, { settle, settled, words }: Commit<T>): Promise<T | null> {
  const { action, untouched, still = '', also = '' } = words;
  const before: Changes = new Map([...changes.keys()].map((file) => [file, existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null]));
  const files = [...changes.keys()].join('、');
  let written: { result: T } | undefined;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
      const result = await settle(tx);
      if (result === null) return null;
      alive();
      write(root, changes);
      written = { result };
      await importLibrary(tx, readLibrary(root));
      return result;
    });
  } catch (e) {
    // 还没有动文件，或 write 自己已经还原
    if (!written && e instanceof UserError) throw e;
    console.error(describeError(e));
    if (!written) throw new UserError(`没有发布成功，${untouched}。请排除启动门户的窗口里的报错后再试`);
    const { result } = written;
    const committed = await wasCommitted(db, (tx) => settled(tx, result));
    if (committed) return result;
    if (committed === undefined) throw new UserError(`数据库连接中断，不知道这次${action}有没有生效。${files ? `${files} 里已是新内容，没有还原。` : ''}请重启门户，核对门户上的内容${also}`);
    try {
      write(root, before);
    } catch (failure) {
      console.error(failure);
      throw new UserError(`没有发布成功${still}，但 ${files} 没能还原，里面可能还是新内容，请人工检查`);
    }
    throw new UserError(`没有发布成功，记录已还原${still}。请排除启动门户的窗口里的报错后再试`);
  }
}

/** 等还没结束的提交有了结果再查；查不到时返回 undefined */
async function wasCommitted(db: Db, settled: (tx: Tx) => Promise<boolean>): Promise<boolean | undefined> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '10s'`);
      await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
      return settled(tx);
    });
  } catch (e) {
    console.error(describeError(e));
    return undefined;
  }
}
