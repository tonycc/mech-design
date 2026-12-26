// 品类增加部位以后，哪些家族还没有按它标注过。任务、待处理和按部位查询时注明的件数都以这里为准

import { type PatentRecord, type PatentText, withConfirmedKinds } from '@mech-design/shared';
import { COMMON, type Family, type Library, type PatentFile } from './library.ts';

/** 标注部位时看的权利要求；从属的范围更小，不看 */
export const LABEL_KINDS: PatentText['claims'][number]['kind'][] = ['independent', 'cross_reference', 'to_confirm'];
const claimsToLabel = ({ record, text }: Pick<PatentFile, 'record' | 'text'>) => withConfirmedKinds(record, text).claims.filter((c) => LABEL_KINDS.includes(c.kind)).map((c) => c.hash);

/** 按哪些部位判断过。换了原文、重新解析或改了类型，有以前没看过的权利要求时，都不算 */
export function checkedSlots(patent: Pick<PatentFile, 'record' | 'text'>): Record<string, string[]> {
  const { slots_checked: checked = {}, slots_checked_claims: seen = [] } = patent.record;
  return claimsToLabel(patent).every((hash) => seen.includes(hash)) ? checked : {};
}
/** 记下这次按哪些部位判断过；以前的仍然有效就合在一起 */
export function markChecked(patent: { record: PatentRecord; text: PatentText }, domain: string, slots: string[]): Pick<PatentRecord, 'slots_checked' | 'slots_checked_claims'> {
  const claims = [...new Set(claimsToLabel(patent))];
  if (!claims.length) return {};
  const before = checkedSlots(patent);
  return { slots_checked: { ...before, [domain]: [...new Set([...(before[domain] ?? []), ...slots])] }, slots_checked_claims: claims };
}

/** 有权利要求可供标注的；外观设计不标 */
export const canLabel = ({ record, text }: PatentFile) => (record.parse_state === 'elements_done' || record.parse_state === 'not_split') && record.patent_right_type !== 'design' && claimsToLabel({ record, text }).length > 0;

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
      .filter((s) => !family.patents.some((p) => p.record.domain_slots[domain]?.includes(s)) && usable.some((p) => !checkedSlots(p)[domain]?.includes(s)));
    return left.length ? [[domain, left]] : [];
  }));
}
