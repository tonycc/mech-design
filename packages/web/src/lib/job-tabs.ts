import type { Api } from '@mech-design/server';

type Job = Api['job'];
export type JobTab = 'patents' | 'conclusions' | 'results' | 'records' | 'original';

/** 任务详情的页签。种类相同的任务页签相同，没有内容的也列出 */
export function tabsOf({ kind, patents, document, extraction, related, file }: Pick<Job, 'kind'> & { patents: unknown[]; document: { conclusions: unknown[] } | null; extraction: { conclusions: unknown[] } | null; related: unknown[]; file: unknown }): { key: JobTab; name: string }[] {
  const found = (document ?? extraction)?.conclusions.length ?? 0;
  return [
    ...(['document', 'label', 'merge'].includes(kind) ? [] : [{ key: 'patents' as const, name: `各国专利 ${patents.length}` }]),
    ...(kind === 'label' || kind === 'merge' ? [] : [{ key: 'conclusions' as const, name: `${kind === 'document' ? '拆出的结论' : '提炼的设计知识'} ${found}` }]),
    { key: 'results', name: '各步结果' },
    { key: 'records', name: `处理记录 ${related.length}` },
    ...(file ? [{ key: 'original' as const, name: '原件' }] : []),
  ];
}
/** 地址里没有写明，或这种任务没有的，打开第一个 */
export const pickTab = (tabs: { key: JobTab }[], wanted: unknown): JobTab => (tabs.find((t) => t.key === wanted) ?? tabs[0]!).key;

interface Place { text: string; to: string | null }
const CLAIM = /^\d+$/;
/** 一条结论引用了哪里。专利的可以打开，权利要求定位到那一条；其余的只写位置 */
export function placesOf({ quotes }: { quotes: { where: string; source?: string | null }[] }, patents: Pick<Job['patents'][number], 'docId' | 'publication'>[]): Place[] {
  return [...new Map(quotes.map((q) => [q.source ?? q.where, q])).values()].map(({ where, source }) => {
    if (!source) return { text: where === 'description' ? '说明书' : where, to: null };
    const at = source.lastIndexOf('#');
    const [id, anchor] = [source.slice(0, at), source.slice(at + 1)];
    const patent = patents.find((p) => p.docId === id);
    const claim = CLAIM.test(anchor);
    return { text: `${patent?.publication ?? id} ${claim ? `权利要求 ${anchor}` : '说明书'}`, to: patent ? `/patent/${encodeURIComponent(id)}${claim ? `/${anchor}` : ''}` : null };
  });
}
