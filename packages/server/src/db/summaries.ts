// 各家族的摘要，供挑选专利。没有摘要的用各件独立权利要求的原文代替

import { and, eq, inArray, ne } from 'drizzle-orm';
import { patentClaims, patentDocuments } from './schema.ts';
import type { Tx } from './snapshot.ts';

export interface FamilySummary {
  /** 为 null 时看 claims；claims 也没有的是还没有取到原文，只有标题 */
  text: string | null;
  /** 复核指出、重写后仍没有改好的问题 */
  problem: string | null;
  claims: { docId: string; publication: string; language: string; claimNo: number; text: string }[];
}

export async function familySummaries(tx: Tx, familyIds: string[]): Promise<Map<string, FamilySummary>> {
  const ids = [...new Set(familyIds)];
  if (!ids.length) return new Map();
  const rows = await tx.selectDistinctOn([patentDocuments.familyId], { familyId: patentDocuments.familyId, text: patentDocuments.summary, problem: patentDocuments.summaryProblem })
    .from(patentDocuments).where(inArray(patentDocuments.familyId, ids)).orderBy(patentDocuments.familyId, patentDocuments.docId);
  const without = rows.filter((r) => !r.text).map((r) => r.familyId);
  // 类型还没有确认的也可能是独立权利要求，一并给出
  const claims = without.length
    ? await tx.select({ familyId: patentDocuments.familyId, docId: patentDocuments.docId, publication: patentDocuments.effectivePublication, language: patentDocuments.textLanguage, claimNo: patentClaims.claimNo, text: patentClaims.text })
        .from(patentClaims).innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId))
        .where(and(inArray(patentDocuments.familyId, without), ne(patentDocuments.patentRightType, 'design'), inArray(patentClaims.kind, ['independent', 'cross_reference', 'to_confirm'])))
        .orderBy(patentDocuments.country, patentDocuments.docId, patentClaims.claimNo)
    : [];
  return new Map(rows.map(({ familyId, text, problem }) => [familyId, { text, problem, claims: claims.filter((c) => c.familyId === familyId).map(({ familyId: _, ...c }) => c) }]));
}
