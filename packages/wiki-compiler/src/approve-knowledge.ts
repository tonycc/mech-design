// 研发负责人审定失效模式、设计基线和结构方案。先存为待发布的改动，发布时才写入核对人、日期和校验值

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, type Handler, isKnowledgeDisabled, pendingKnowledge, saveApproval, UserError, withFetchLock } from '@mech-design/server';
import { type ChangeOf, type KnowledgeApproval, requiresApproval } from '@mech-design/shared';
import type { Changes } from './family-records.ts';
import { knowledgeHash, validReview } from './content-hash.ts';
import { corrected, editKnowledge, publishedEntry } from './correct-knowledge.ts';
import type { Library } from './library.ts';
import { mustApply } from './publish-changes.ts';

/** 校验值含严重度，所以按填好严重度之后的内容算 */
export function applyApproval(root: string, library: Library, { target, payload: { severity }, baseHash, by, on }: Omit<ChangeOf<'approval'>, 'id'>): Changes {
  const entry = library.knowledge.find((k) => k.record.record_id === target);
  if (!entry) throw new UserError(`${target} 已经移除`);
  const { where, record } = entry;
  const next = severity ? { ...record, severity } : record;
  const hash = knowledgeHash(library, next);
  // 上次写好文件后中断，已经在记录里
  if (record.reviewed_by === by && record.reviewed_on === on && record.reviewed_hash === hash && knowledgeHash(library, record) === hash) return new Map();
  if (knowledgeHash(library, record) !== baseHash) throw new UserError('审定以后内容已经变了');
  return new Map([[where, editKnowledge(readFileSync(join(root, where), 'utf8'), target, { ...(record.severity === next.severity ? {} : { severity: severity! }), reviewed_by: by, reviewed_on: on, reviewed_hash: hash }, '请直接修改记录文件的写法')]]);
}

/** 审定的是待发布的更正之后的内容；没有这一条时返回 null */
export const approveKnowledge = ({ db, root }: { db: Db; root: string }, recordId: string, { version, severity }: KnowledgeApproval, handler: Handler): Promise<object | null> =>
  withFetchLock(db, async () => {
    const found = await publishedEntry(db, root, recordId, '审定');
    if (!found) return null;
    const { library, record, hash } = found;
    if (!requiresApproval(record.kind)) throw new UserError('这一类设计知识不用审定');
    if (await isKnowledgeDisabled(db, recordId)) throw new UserError('这一条已停用，请先恢复再审定');
    if (record.kind === 'failure_mode' && !severity) throw new UserError('请选择严重度');
    if (record.kind !== 'failure_mode' && severity) throw new UserError('只有失效模式填写严重度');
    const { correction, approval } = await pendingKnowledge(db, recordId);
    if (approval) throw new UserError('这一条已经审定过，正等着发布，请刷新页面');
    if (!correction && validReview(record, hash).reviewedBy) throw new UserError('这一条已经审定过，请刷新页面');
    const baseHash = correction?.payload.hash ?? hash;
    if (baseHash !== version) throw new UserError('内容已经变了，请刷新页面，看过现在的内容再审定');
    const { statement } = correction ? corrected(record, correction.payload) : record;
    const change = { kind: 'approval' as const, target: recordId, title: statement, payload: severity ? { severity } : {}, baseHash, ...handler };
    mustApply(library, [...(correction ? [correction] : []), change]);
    await saveApproval(db, change, correction?.id);
    return {};
  });
