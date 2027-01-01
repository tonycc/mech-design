// 发布更新：把攒着的改动依次在现在的记录上重做，全部合格才写入并发布，否则一项也不发布

import { type Db, type Handler, mustMatch, pendingChanges, releaseChanges, UserError, withdrawChange } from '@mech-design/server';
import type { ChangeKind, ChangeOf, RecordChange } from '@mech-design/shared';
import { applyApproval } from './approve-knowledge.ts';
import { applyChanges, errorsIn, listErrors, tryChanges } from './build-library.ts';
import { commitRecords, loadGood, withRecords } from './commit-records.ts';
import { applyCorrection } from './correct-knowledge.ts';
import type { Issue, Library } from './library.ts';
import type { Changes } from './records.ts';
import { applyRestore } from './record-history.ts';
import { applyRegister } from './register-check.ts';
import { applyCoverage } from './register-coverage.ts';
import { applyTerm, applyTermSplit } from './resolve-term.ts';

type Proposed<K extends ChangeKind = ChangeKind> = { [X in K]: Omit<ChangeOf<X>, 'id'> }[K];
/** 各种改动怎样改记录。所依据的内容变了的抛出 UserError，不硬套 */
const APPLY: { [K in ChangeKind]: { name: string; apply: (library: Library, change: Proposed<K>) => Changes } } = {
  correction: { name: '更正', apply: applyCorrection },
  approval: { name: '审定', apply: applyApproval },
  term: { name: '用语', apply: applyTerm },
  term_split: { name: '拆开名称', apply: applyTermSplit },
  coverage: { name: '采集记录', apply: applyCoverage },
  register: { name: '官方查册', apply: applyRegister },
  restore: { name: '恢复', apply: applyRestore },
};
const applyOne = <K extends ChangeKind>(library: Library, change: Proposed<K> & { kind: K }) => APPLY[change.kind].apply(library, change);
const describe = (errors: Issue[]) => `改动后有 ${errors.length} 处不合格：\n${listErrors(errors)}`;

/** 依次重做，每一项都以前几项改好的内容为准，不存；problems 指明哪几项不行；names 是每条记录由哪几种改动改成 */
export function replay(library: Library, list: Proposed[]): { changes: Changes; problems: { change: Proposed; message: string }[]; names: Map<string, Set<string>> } {
  const names = new Map<string, Set<string>>();
  const changes: Changes = new Map();
  const problems: { change: Proposed; message: string }[] = [];
  const steps: { change: Proposed; upTo: Changes }[] = [];
  let now = library;
  for (const change of list) {
    // 更正不行的，针对它的审定随它一起撤回，不另列
    if (change.kind === 'approval' && problems.some((p) => p.change.kind === 'correction' && p.change.target === change.target)) continue;
    try {
      const own = applyOne(now, change);
      now = applyChanges(now, own);
      for (const [key, record] of own) {
        changes.set(key, record);
        names.set(key, (names.get(key) ?? new Set()).add(APPLY[change.kind].name));
      }
      steps.push({ change, upTo: new Map(changes) });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      problems.push({ change, message: e.message });
    }
  }
  if (!problems.length && errorsIn(now).length) {
    // 找出从哪一项起不合格
    for (const { change, upTo } of steps) {
      const errors = tryChanges(library, upTo);
      if (!errors.length) continue;
      problems.push({ change, message: describe(errors) });
      break;
    }
  }
  return { changes, problems, names };
}

/** 提出时先试一遍，做不成的不存。library 须是刚读的 */
export function mustApply(library: Library, list: Proposed[]): void {
  const { problems } = replay(library, list);
  if (problems.length) throw new UserError(`没有保存：${problems.map((p) => p.message).join('\n')}`);
}

/** 发布页面上看到的那些改动，成为新的一版。任何一步失败时，记录和待发布的改动都不变；不知道有没有生效的，如实说明 */
export const publishChanges = ({ db, root }: { db: Db; root: string }, checksum: string, handler: Handler): Promise<{ version: number }> =>
  withRecords(db, async (alive) => {
    const pending: RecordChange[] = await pendingChanges(db);
    mustMatch(pending, checksum);
    if (!pending.length) throw new UserError('没有待发布的改动');
    const library = await loadGood({ db, root });
    const { changes, problems, names } = replay(library, pending);
    if (problems.length) throw new UserError(`没有发布，知识库内容不变。请撤回以下改动，需要的重新提出：\n${problems.map(({ change, message }) => `${APPLY[change.kind].name}“${change.title}”（${change.target}）：${message}`).join('\n')}`);
    const { version } = (await commitRecords({ db, root, alive }, library, changes, {
      settle: (tx) => releaseChanges(tx, checksum, handler),
      by: handler.by,
      action: (key) => [...names.get(key)!].join('、'),
      version: (released) => released.version,
      words: { action: '发布', untouched: '记录和待发布的改动都没有变' },
    }))!;
    return { version };
  });

/** 撤回一项；没有这一项时返回 null */
export const withdraw = (place: { db: Db; root: string }, id: number): Promise<object | null> => withRecords(place.db, () => withdrawChange(place.db, id));
