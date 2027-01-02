import type { PatentRecord, Vocabulary } from '@mech-design/shared';
import type { Db } from './client.ts';
import { libraryRecords } from './library-schema.ts';
import { patentClaims, patentDocuments } from './schema.ts';
import { snapshot } from './snapshot.ts';
import { readVocabulary } from './vocabulary.ts';
import { documentTermUses } from './term-merges.ts';
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';

/** 标准用语：同一个零件有几个名称的，和用到它的专利与文档 */
export const listTerms = (db: Db) =>
  snapshot(db, async (tx) => {
    const [record] = await tx.select({ content: libraryRecords.content }).from(libraryRecords).where(eq(libraryRecords.kind, 'vocabulary'));
    const stored = (record?.content as Partial<Vocabulary> | undefined)?.structure_terms ?? [];
    // 归并进来的可能与标准名称同名，这时没有其他名称，也要列出才能拆开
    const terms = (await readVocabulary(tx)).structureTerms.filter((t) => t.kind === '零件').map((t) => {
      const merged = stored.filter((x) => x.same_as === t.id);
      return { id: t.id, name: t.name, names: [...new Set([...t.synonyms, ...merged.map((x) => x.name)])], merged };
    }).filter((t) => t.names.length);
    if (!terms.length) return [];
    const claims = await tx
      .select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, publication: patentDocuments.effectivePublication, elements: patentClaims.elements })
      .from(patentClaims).innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId)).where(isNotNull(patentClaims.elements)).orderBy(asc(patentClaims.docId), asc(patentClaims.claimNo));
    // 设计知识的记录里没有用语一栏，文档的对应关系只存在采集库，写的是归并以前的
    const documents = await documentTermUses(tx);
    const standard = new Map(stored.map((t) => [t.id, t.same_as ?? t.id]));
    const usesOf = (id: string) => claims.filter((c) => c.elements!.some((e) => e.structure_terms.includes(id)));
    // 查询用的表里写的是归并以后的，归并以前各是哪件专利的要看记录
    const users = [...new Set(terms.filter((t) => t.merged.length).flatMap((t) => usesOf(t.id).map((c) => c.docId)))];
    const records = users.length ? (await tx.select({ content: libraryRecords.content }).from(libraryRecords).where(and(eq(libraryRecords.kind, 'patent'), inArray(libraryRecords.id, users))).orderBy(asc(libraryRecords.id))).map((r) => r.content as PatentRecord) : [];
    return terms.map((t) => ({
      ...t,
      /** 归并在它下面、可以拆开的；名称可以相同，靠来源区分 */
      merged: t.merged.map((x) => ({
        id: x.id, name: x.name,
        sources: [
          ...records.filter((r) => r.independent_claims?.some((c) => c.elements.some((e) => e.structure_terms.includes(x.id)))).map((r) => r.effective_publication),
          ...documents.filter((d) => d.terms.some((u) => u.id === x.id)).map((d) => d.refId),
        ],
      })),
      /** 一件专利只列用到它的第一条权利要求 */
      patents: [...new Map(usesOf(t.id).reverse().map(({ elements: _, ...c }) => [c.docId, c])).values()].reverse(),
      documents: documents.filter((d) => d.terms.some((x) => (standard.get(x.id) ?? x.id) === t.id)).map((d) => ({ recordId: d.recordId, label: `${d.refId} ${[...new Set(d.quotes.map((q) => q.where))].join('、')}` })),
    }));
  });
