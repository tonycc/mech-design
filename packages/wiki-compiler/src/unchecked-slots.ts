// 品类增加部位以后，哪些家族还没有按它标注过。任务、待处理和按部位查询时注明的件数都以这里为准

import { COMMON, type Family, type Library, type PatentFile } from './library.ts';

/** 有权利要求原文可供标注的；外观设计不标 */
export const canLabel = ({ record, text }: PatentFile) => (record.parse_state === 'elements_done' || record.parse_state === 'not_split') && record.patent_right_type !== 'design' && text.claims.length > 0;

/**
 * 一个家族还没有按哪些部位标注过：品类 → 部位。家族中任一件命中，按部位就查得到整个家族，不再算；
 * 没有命中的，每件可标注的都判断过才算标注过
 */
export function uncheckedSlots(library: Library, family: Family): Record<string, string[]> {
  const labelled = family.patents.flatMap((p) => Object.entries(p.record.domain_slots).flatMap(([d, slots]) => (slots.length ? [d] : [])));
  const domains = new Set([...(family.packageId === COMMON ? [] : [family.packageId]), ...labelled]);
  const usable = family.patents.filter(canLabel);
  return Object.fromEntries([...domains].flatMap((domain) => {
    const left = (library.vocabularies.get(domain)?.componentSlots ?? []).map((s) => s.id)
      .filter((s) => !family.patents.some((p) => p.record.domain_slots[domain]?.includes(s)) && usable.some((p) => !p.record.slots_checked?.[domain]?.includes(s)));
    return left.length ? [[domain, left]] : [];
  }));
}
