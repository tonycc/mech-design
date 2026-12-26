// 核对所依据的内容校验值。页面版本、已发布内容和“核对后有没有改过”都用同一种算法；只改标准用语不算改内容

import { claimContentHash, KnowledgeRecord, patentVersion, recordHash, type ReferenceRecord, type Seen, withConfirmedKinds } from '@mech-design/shared';
import type { Library, PatentFile } from './library.ts';

/** 与专利页的 version 相同，见 getPatent */
export function patentHash({ record, text }: Pick<PatentFile, 'record' | 'text'>): string {
  const elements = new Map(record.independent_claims.map((c) => [c.claim_no, c.elements]));
  return patentVersion(
    { effectivePublication: record.effective_publication, parseState: record.parse_state, splitProblem: record.split_problem ?? null },
    withConfirmedKinds(record, text).claims.map((c) => ({ claimNo: c.claim_no, kind: c.kind, contentHash: claimContentHash(c.text, elements.get(c.claim_no) ?? null) })).sort((a, b) => a.claimNo - b.claimNo),
  );
}

/** 引用的非专利出处 */
export function citedBy(library: Library, { sources }: KnowledgeRecord): ReferenceRecord[] {
  return [...new Set(sources.map((s) => s.split('#')[0]!))].flatMap((id) => library.references.find(({ record }) => record.ref_id === id)?.record ?? []);
}
/** 不含 source_basis：来源更新过而所引的部分没有变时，核对仍然有效。与库里 design_knowledge.content_hash 相同，也用来判断文件里的这条是否已经发布 */
export function knowledgeHash(library: Library, record: KnowledgeRecord): string {
  const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, source_basis: _basis, ...content } = record;
  return recordHash([content, citedBy(library, record)]);
}

/** 已发布的一条现在的样子，连同核对情况；放进待处理，保存时用来认出后来有没有人动过 */
export function seenOf(library: Library, now: KnowledgeRecord): Seen {
  // 校验值与各栏的先后有关，还没有写进文件的先按记录的格式排好
  const record = KnowledgeRecord.parse(now);
  const { reviewed_by = null, reviewed_on = null, reviewed_hash = null, severity = null } = record;
  return { hash: knowledgeHash(library, record), review: { reviewed_by, reviewed_on, reviewed_hash, severity } };
}

type Review = Pick<KnowledgeRecord, 'reviewed_on' | 'reviewed_hash'> & { reviewed_by?: string | null | undefined };
/** 核对人和日期；不齐全，或核对后内容改过的，不算核对过 */
export const validReview = ({ reviewed_by, reviewed_on, reviewed_hash }: Review, hash: string) =>
  reviewed_by && reviewed_on && reviewed_hash === hash ? { reviewedBy: reviewed_by, reviewedOn: reviewed_on } : { reviewedBy: null, reviewedOn: null };
/** 写了核对人和日期却不算数的原因 */
export function reviewProblem({ reviewed_by, reviewed_on, reviewed_hash }: Review, hash: string, todo = '请在门户重新核对'): string | undefined {
  if (!reviewed_by || !reviewed_on || reviewed_hash === hash) return undefined;
  return `${reviewed_hash ? '核对后内容改过' : '写了核对人和日期，没有核对时的校验值'}，按未经人工核对显示，${todo}`;
}
