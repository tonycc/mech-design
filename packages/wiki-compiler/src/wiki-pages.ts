// 按现在的记录应该有哪些 Wiki 页面。内容由 weaver-linter.ts 写出，只存在数据库里

import { type WikiKind, wikiSlug } from '@mech-design/shared';
import type { Library } from './library.ts';

export interface PageRef {
  kind: WikiKind;
  /** 结构方案或家族的编号；各国法律状态只有一页，为空 */
  id: string;
  title: string;
}
export const slugOf = ({ kind, id }: Pick<PageRef, 'kind' | 'id'>) => wikiSlug(kind, id);

/** 一页各国法律状态，每种结构方案一页，每个家族一页 */
export function expectedPages(library: Pick<Library, 'knowledge' | 'families'>): PageRef[] {
  return [
    { kind: 'status', id: '', title: '各国法律状态' },
    ...library.knowledge.filter((k) => k.record.kind === 'structure').map(({ record }): PageRef => ({ kind: 'structure', id: record.record_id, title: record.statement })),
    ...library.families.map(({ record }): PageRef => ({ kind: 'source', id: record.family_id, title: record.title })),
  ];
}
