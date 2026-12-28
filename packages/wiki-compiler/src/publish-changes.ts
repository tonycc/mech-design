// 发布更新：把攒着的改动依次在现在的记录上重做，全部合格才写入 records/ 并发布，否则一项也不发布

import { type Db, type Handler, mustMatch, pendingChanges, releaseChanges, UserError, withdrawChange } from '@mech-design/server';
import type { ChangeKind, ChangeOf, RecordChange } from '@mech-design/shared';
import { applyApproval } from './approve-knowledge.ts';
import { checkLibrary } from './check.ts';
import { commitRecords, withRecords } from './commit-records.ts';
import { applyCorrection } from './correct-knowledge.ts';
import { type Changes, inCopy, readGood, tryChanges, write } from './family-records.ts';
import { type Issue, type Library, readLibrary } from './library.ts';
import { applyRegister } from './register-check.ts';
import { applyCoverage } from './register-coverage.ts';
import { applyTerm } from './resolve-term.ts';
import { importPages, StalePages } from './sync-index.ts';
import { stalePages } from './weaver-linter.ts';

type Proposed<K extends ChangeKind = ChangeKind> = { [X in K]: Omit<ChangeOf<X>, 'id'> }[K];
/** 各种改动怎样改记录。所依据的内容变了的抛出 UserError，不硬套 */
const APPLY: { [K in ChangeKind]: { name: string; apply: (root: string, library: Library, change: Proposed<K>) => Changes } } = {
  correction: { name: '更正', apply: applyCorrection },
  approval: { name: '审定', apply: applyApproval },
  term: { name: '用语', apply: applyTerm },
  coverage: { name: '采集记录', apply: applyCoverage },
  register: { name: '官方查册', apply: applyRegister },
};
const applyOne = <K extends ChangeKind>(root: string, library: Library, change: Proposed<K> & { kind: K }) => APPLY[change.kind].apply(root, library, change);
const describe = (errors: Issue[]) => `改动后有 ${errors.length} 处不合格：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`;

/** 在副本里依次重做，每一项都以前几项改好的内容为准；problems 指明哪几项不行 */
export function replay(root: string, list: Proposed[]): { changes: Changes; problems: { change: Proposed; message: string }[] } {
  return inCopy(root, (copy) => {
    const changes: Changes = new Map();
    const problems: { change: Proposed; message: string }[] = [];
    const steps: { change: Proposed; upTo: Changes }[] = [];
    for (const change of list) {
      // 更正不行的，针对它的审定随它一起撤回，不另列
      if (change.kind === 'approval' && problems.some((p) => p.change.kind === 'correction' && p.change.target === change.target)) continue;
      try {
        const own = applyOne(copy, readLibrary(copy), change);
        write(copy, own);
        for (const [file, content] of own) changes.set(file, content);
        steps.push({ change, upTo: new Map(changes) });
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
        problems.push({ change, message: e.message });
      }
    }
    if (!problems.length && checkLibrary(readLibrary(copy)).some((i) => i.level === 'error')) {
      // 找出从哪一项起不合格
      for (const { change, upTo } of steps) {
        const errors = tryChanges(root, upTo);
        if (!errors.length) continue;
        problems.push({ change, message: describe(errors) });
        break;
      }
    }
    return { changes, problems };
  });
}

/** 提出时先试一遍，做不成的不存。library 须是刚读的 */
export function mustApply({ root }: Library, list: Proposed[]): void {
  const { problems } = replay(root, list);
  if (problems.length) throw new UserError(`没有保存：${problems.map((p) => p.message).join('\n')}`);
}

/** 发布页面上看到的那些改动，成为新的一版。任何一步失败时，记录、门户和待发布的改动都不变；不知道有没有生效的，如实说明 */
export const publishChanges = ({ db, root }: { db: Db; root: string }, checksum: string, handler: Handler): Promise<{ version: number }> =>
  withRecords({ db, root }, async (alive) => {
    const pending: RecordChange[] = await pendingChanges(db);
    mustMatch(pending, checksum);
    if (!pending.length) throw new UserError('没有待发布的改动');
    const library = readGood(root);
    const stale = stalePages(library);
    if (stale.length) {
      // 记录可能是刚在文件里改的，让页面也列出来
      await importPages(db, library);
      throw new StalePages(stale.map((p) => p.title));
    }
    const { changes, problems } = replay(root, pending);
    if (problems.length) throw new UserError(`没有发布，知识库内容不变。请撤回以下改动，需要的重新提出：\n${problems.map(({ change, message }) => `${APPLY[change.kind].name}“${change.title}”（${change.target}）：${message}`).join('\n')}`);
    const { version } = (await commitRecords({ db, root, alive }, changes, {
      // 从开头查过到写完文件，其间可能有人保存了记录
      noStale: true,
      settle: (tx) => releaseChanges(tx, checksum, handler),
      words: { action: '发布', untouched: '记录、门户和待发布的改动都没有变', still: '，改动仍待发布' },
    }).catch(async (e: unknown) => {
      if (e instanceof StalePages) await Promise.resolve().then(() => importPages(db, readGood(root))).catch(console.error);
      throw e;
    }))!;
    return { version };
  });

/** 撤回一项。先还原没有生效的发布，免得撤回的内容还留在记录里；没有这一项时返回 null */
export const withdraw = (place: { db: Db; root: string }, id: number): Promise<object | null> => withRecords(place, () => withdrawChange(place.db, id));
