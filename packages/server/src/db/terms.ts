import type { StructureTerm } from '@mech-design/shared';
import { pendingChanges } from './changes.ts';
import type { Db } from './client.ts';
import { libraryRecords } from './library-schema.ts';
import { vocabulariesOf } from './portal.ts';
import { patentClaims, patentDocuments } from './schema.ts';
import { snapshot } from './snapshot.ts';
import { documentTermUses } from './term-merges.ts';
import { asc, eq, isNotNull } from 'drizzle-orm';

/** 标准用语：同一个零件有几个名称的，和用到它的专利与文档 */
export const listTerms = (db: Db) =>
  snapshot(db, async (tx) => {
    const terms = (await vocabulariesOf(tx)).flatMap((v) => v.structureTerms.filter((t) => t.kind === '零件' && t.synonyms.length).map((t) => ({ id: t.id, name: t.name, names: t.synonyms, domainId: v.domainId, domain: v.name })));
    if (!terms.length) return [];
    const splitting = new Set((await pendingChanges(tx)).filter((c) => c.kind === 'term_split').map((c) => c.target));
    const claims = await tx
      .select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, publication: patentDocuments.effectivePublication, elements: patentClaims.elements })
      .from(patentClaims).innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId)).where(isNotNull(patentClaims.elements)).orderBy(asc(patentClaims.docId), asc(patentClaims.claimNo));
    // 设计知识的记录里没有用语一栏，文档的对应关系只存在采集库，写的是归并以前的
    const documents = await documentTermUses(tx);
    const domains = await tx.select({ content: libraryRecords.content }).from(libraryRecords).where(eq(libraryRecords.kind, 'domain'));
    const standard = new Map(domains.flatMap((d) => (d.content as { structure_terms?: StructureTerm[] }).structure_terms ?? []).map((t) => [t.id, t.same_as ?? t.id]));
    return terms.map((t) => ({
      ...t,
      /** 已提出拆开，等着发布 */
      splitting: splitting.has(t.id),
      /** 一件专利只列用到它的第一条权利要求 */
      patents: [...new Map(claims.filter((c) => c.elements!.some((e) => e.structure_terms.includes(t.id))).reverse().map(({ elements: _, ...c }) => [c.docId, c])).values()].reverse(),
      documents: documents.filter((d) => d.terms.some((x) => (standard.get(x.id) ?? x.id) === t.id)).map((d) => ({ recordId: d.recordId, label: `${d.refId} ${[...new Set(d.quotes.map((q) => q.where))].join('、')}` })),
    }));
  });
