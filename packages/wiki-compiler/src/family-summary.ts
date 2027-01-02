// 家族的摘要依据什么、现在还能不能用。摘要只供挑选专利，比对和放行不读它

import { type PatentText, recordHash, withConfirmedKinds } from '@mech-design/shared';
import type { Family } from './library.ts';

/** 写摘要时看的权利要求：同族各件的独立权利要求和引用其他主题的；外观设计没有结构可写，不收 */
export function summaryClaims({ patents }: Pick<Family, 'patents'>): { docId: string; country: string; claims: PatentText['claims'] }[] {
  return patents.filter((p) => p.record.patent_right_type !== 'design')
    .map(({ record, text }) => ({ docId: record.doc_id, country: record.country, claims: withConfirmedKinds(record, text).claims.filter((c) => c.kind === 'independent' || c.kind === 'cross_reference') }))
    .filter((p) => p.claims.length);
}
/** 所依据内容的校验值；成员、权利要求的类型或原文变了就不同。没有可依据的为 null */
export function summaryBasis(family: Pick<Family, 'patents'>): string | null {
  const claims = summaryClaims(family);
  return claims.length ? recordHash(claims.map((p) => [p.docId, p.claims.map((c) => [c.claim_no, c.kind, c.hash])])) : null;
}
/** 现在能用的摘要。权利要求变了以后，以前的可能漏掉新的结构，不用 */
export function currentSummary(family: Pick<Family, 'record' | 'patents'>): { summary: string; problem: string | null } | null {
  const { summary, summary_basis: basis, summary_problem: problem = null } = family.record;
  return summary && basis === summaryBasis(family) ? { summary, problem } : null;
}
