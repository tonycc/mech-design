// “品类与部位”页左侧列表的查找、筛选和分页

import type { Api } from '@mech-design/server';
import { markWords } from '@mech-design/shared/highlight';
import { pickPage } from './pages.ts';

type Domain = Api['domains'][number];
export const PAGE_SIZE = 15;
/** has：有内容、没有内容；page 不写时，取 id 所在的那一页 */
export interface Asked { q?: string | undefined; has?: string | undefined; page?: string | undefined; id?: string | undefined }

const hasContent = (d: Domain) => !d.removable || d.slots.some((s) => s.families || s.knowledge);
/** 与页面上标出匹配的字用同一规则 */
const matches = (q: string, { id, name }: { id: string; name: string }) => [id, name].some((x) => markWords(x, [q]).some((p) => p.hit));

export function pickDomains(all: Domain[], { q, has, page: wanted, id }: Asked) {
  const found = all.filter((d) => (!q || [d, ...d.slots].some((x) => matches(q, x))) && (!has || (has === 'yes') === hasContent(d)));
  const { total, page, rows } = pickPage(found, wanted, found.findIndex((d) => d.id === id), PAGE_SIZE);
  return { total, page, rows, current: rows.find((d) => d.id === id) ?? rows[0] };
}
