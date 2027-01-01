import type { Api } from '@mech-design/server';

export type Term = Api['terms'][number];

/** 标准用语页的查找：名称、专利号或文档编号 */
export function findTerms(all: Term[], { q = '', domain }: { q?: string | undefined; domain?: string | undefined }): Term[] {
  const word = q.trim().toLowerCase();
  return all.filter((t) => (!domain || t.domainId === domain)
    && [t.name, ...t.names, ...t.patents.flatMap((p) => [p.publication, p.docId]), ...t.documents.map((d) => d.label)].some((x) => x.toLowerCase().includes(word)));
}
