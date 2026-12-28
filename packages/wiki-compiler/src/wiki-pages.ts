// 按现在的记录应该有哪些 Wiki 页面。内容由 weaver-linter.ts 写出，只存在数据库里

import { type WikiKind, wikiSlug } from '@mech-design/shared';
import type { Library } from './library.ts';

export interface PageRef {
  kind: WikiKind;
  packageId: string;
  /** 部位或家族的编号；各国法律状态每个品类一页，用品类编号 */
  id: string;
  title: string;
}
export const slugOf = ({ kind, packageId, id }: Pick<PageRef, 'kind' | 'packageId' | 'id'>) => wikiSlug(kind, packageId, id);

/** 每个品类一页各国法律状态，每个部位一页，每个家族一页 */
export function expectedPages(library: Pick<Library, 'vocabularies' | 'families'>): PageRef[] {
  const pages: PageRef[] = [];
  for (const [packageId, { componentSlots }] of library.vocabularies) {
    if (!componentSlots.length) continue;
    pages.push({ kind: 'status', packageId, id: packageId, title: '各国法律状态' });
    for (const { id, name } of componentSlots) pages.push({ kind: 'slot', packageId, id, title: name });
  }
  for (const { packageId, record } of library.families) pages.push({ kind: 'source', packageId, id: record.family_id, title: record.title });
  return pages;
}
