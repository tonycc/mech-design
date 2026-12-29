// 审定已经取消，不再新增。以前提出、还没有发布的，仍可以在“发布更新”页发布或撤回

import { UserError } from '@mech-design/server';
import type { ChangeOf } from '@mech-design/shared';
import { knowledgeHash } from './content-hash.ts';
import { setKnowledge } from './correct-knowledge.ts';
import type { Library } from './library.ts';
import type { Changes } from './records.ts';

/** 校验值含严重度，所以按填好严重度之后的内容算 */
export function applyApproval(library: Library, { target, payload: { severity }, baseHash, by, on }: Omit<ChangeOf<'approval'>, 'id'>): Changes {
  const entry = library.knowledge.find((k) => k.record.record_id === target);
  if (!entry) throw new UserError(`${target} 已经移除`);
  const { record } = entry;
  const next = severity ? { ...record, severity } : record;
  const hash = knowledgeHash(library, next);
  if (knowledgeHash(library, record) !== baseHash) throw new UserError('审定以后内容已经变了');
  return setKnowledge(library, entry.packageId, { ...next, reviewed_by: by, reviewed_on: on, reviewed_hash: hash });
}
