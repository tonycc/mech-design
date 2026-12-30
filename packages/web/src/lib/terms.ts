// 标准用语页：候选用语按用到它的专利家族或文档归拢

import type { Api } from '@mech-design/server';

export type Candidate = Api['terms']['candidates'][number];
/** 这一处用到的候选，来源只列这一处的；一件专利几条权利要求都用到的，只列第一条 */
export interface CandidateRow { term: Candidate; sources: Candidate['sources']; documents: Candidate['documents'] }
export interface CandidateGroup { key: string; name: string; domain: string; rows: CandidateRow[] }

/** 列出符合条件的候选；几处都用到的，每处都列 */
export function groupCandidates(all: Candidate[], { q = '', kind, domain }: { q?: string | undefined; kind?: string | undefined; domain?: string | undefined }): { total: number; groups: CandidateGroup[] } {
  const word = q.trim().toLowerCase();
  const has = (...texts: string[]) => texts.some((t) => t.toLowerCase().includes(word));
  const groups = new Map<string, CandidateGroup>();
  let total = 0;
  for (const c of all) {
    if ((kind && c.kind !== kind) || (domain && c.domainId !== domain)) continue;
    // 只有出处符合的，列在那一处；叫法符合的，各处都列
    const named = has(c.name);
    const sources = c.sources.filter((s) => named || has(s.publication, s.docId));
    const documents = c.documents.filter((d) => named || has(d.refId));
    if (!named && !sources.length && !documents.length) continue;
    total++;
    const places = new Map<string, string>([
      ...sources.map((s) => [`family-${s.familyId}`, s.title] as const),
      ...documents.map((d) => [`document-${d.refId}`, `${d.refId} ${d.title}`] as const),
    ]);
    if (!places.size) places.set('unused', '没有专利或文档用到');
    for (const [key, name] of places) {
      // 同一家族可以属于几个品类
      const id = `${key}/${c.domainId}`;
      const group = groups.get(id) ?? { key: id, name, domain: c.domain, rows: [] };
      group.rows.push({ term: c, sources: c.sources.filter((s, i, all) => `family-${s.familyId}` === key && all.findIndex((x) => x.docId === s.docId) === i), documents: c.documents.filter((d) => `document-${d.refId}` === key) });
      groups.set(id, group);
    }
  }
  return { total, groups: [...groups.values()] };
}
