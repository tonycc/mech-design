import { inArray } from 'drizzle-orm';
import { type designKnowledge, patentDocuments } from './schema.ts';
import type { Tx } from './snapshot.ts';

type Knowledge = typeof designKnowledge.$inferSelect;

/** 每条知识附上来源的显示文字；专利来源带编号，可以点开 */
export async function describeSources<T extends Pick<Knowledge, 'sources' | 'citedReferences'>>(tx: Tx, records: T[]) {
  const ids = [...new Set(records.flatMap((k) => k.sources.map((s) => s.split('#')[0]!)))];
  const documents = ids.length
    ? await tx.select({ docId: patentDocuments.docId, publication: patentDocuments.effectivePublication }).from(patentDocuments).where(inArray(patentDocuments.docId, ids))
    : [];
  const publications = new Map(documents.map((d) => [d.docId, d.publication]));
  return records.map((k) => ({
    ...k,
    links: k.sources.map((source) => {
      const [id = '', anchor = ''] = source.split('#');
      const publication = publications.get(id);
      const claimNo = /^\d+$/.test(anchor) ? Number(anchor) : null;
      if (publication) return { docId: id, claimNo, label: `${publication} ${claimNo ? `权利要求 ${claimNo}` : '说明书'}` };
      const reference = k.citedReferences.find((r) => r.ref_id === id);
      return { docId: null, claimNo: null, label: `${reference?.title ?? id} ${anchor}` };
    }),
  }));
}
