import type { Api } from '@mech-design/server';
import type { ConclusionTask } from '@mech-design/shared/review-state';
import { countryName } from '@mech-design/shared/country-codes';

type Review = Api['review'];
export type PendingConclusion = Review['conclusions'][number];
export type PendingKinds = Review['kinds'][number];
export type Hint = Review['hints']['conclusions'][number];

/** 按要做的事分组，依次列出 */
export const PENDING_GROUPS = {
  kinds: '确认权利要求类型', slots: '给专利家族选部位', versions: '选以哪国的原文为准', repeat: '判断是不是同一条', writing: '核对改好的写法', slot: '给失效模式选部位', unit: '补上单位', check: '核对结论', split: '重新拆解', missing: '重新抓取', labels: '补标部位',
} as const satisfies Record<ConclusionTask | 'kinds' | 'slots' | 'split' | 'missing' | 'labels', string>;
export type PendingGroup = keyof typeof PENDING_GROUPS;

const patentOf = (p: { country: string; publication: string }) => `${countryName(p.country)} ${p.publication}`;
const hintOf = ({ hints }: Review, c: PendingConclusion): Hint => hints.conclusions[c.id] ?? { task: 'check', statement: c.draft.record.statement, conditions: c.draft.record.conditions ?? '', changes: [] };

/** 左侧的一条。at 是链接里用的编号，第一个用来写进地址；补标的另有各个家族的 */
export const pendingOf = (review: Review) => {
  const { kinds, slots, conclusions, split, missing, labels } = review;
  const all = [
    ...kinds.map((k) => ({ type: 'kinds' as const, group: 'kinds' as PendingGroup, at: [`kinds-${k.docId}`], title: `${patentOf(k)} 权利要求 ${k.claims.map((c) => c.claimNo).join('、')}`, version: k.version, item: k })),
    ...slots.map((u) => ({ type: 'slots' as const, group: 'slots' as PendingGroup, at: [`slots-${u.familyId}`], title: `${u.request} ${u.title}`, version: '', item: u })),
    ...conclusions.map((c) => { const hint = hintOf(review, c); return { type: 'conclusions' as const, group: hint.task as PendingGroup, at: [`conclusion-${c.id}`], title: c.title, version: c.version, item: c, hint }; }),
    ...split.map((p) => ({ type: 'split' as const, group: 'split' as PendingGroup, at: [`split-${p.docId}`], title: `${patentOf(p)} ${p.title}`, version: p.version, item: p })),
    ...missing.map((m) => ({ type: 'missing' as const, group: 'missing' as PendingGroup, at: [`missing-${m.docId}`], title: `${patentOf(m)} ${m.title}`, version: '', item: m })),
    ...labels.map((l) => ({ type: 'labels' as const, group: 'labels' as PendingGroup, at: [`labels-${l.domain}`, ...l.families.map((f) => `label-${l.domain}-${f.familyId}`)], title: l.name, version: '', item: l })),
  ];
  return (Object.keys(PENDING_GROUPS) as PendingGroup[]).flatMap((g) => all.filter((p) => p.group === g));
};
export type Pending = ReturnType<typeof pendingOf>[number];

/** 处理完一条，接着显示原来位置上的下一条；最后一条处理完的回到前一条 */
export const nextOf = (all: Pending[], handled: Pending): Pending | undefined => {
  const at = all.findIndex((p) => p.at[0] === handled.at[0]);
  const rest = all.filter((p) => p.at[0] !== handled.at[0]);
  return rest[at] ?? rest[at - 1];
};

/** 说法相同的国家合成一栏：第一栏是原来所引的，其余各栏取自另几国的原文 */
export interface Side { countries: string[]; source: string; statement: string; conditions: string; requiredMeasure: string; quotes: { country: string; language: string | undefined; text: string }[]; problems: string[] }
export function sidesOf({ draft, wordings }: Pick<PendingConclusion, 'draft' | 'wordings'>): Side[] {
  const { versions, record, quote } = draft;
  if (!versions) return [];
  const own = versions.source.slice(0, 2);
  const written = versions.others.filter((v) => v.quotes);
  const quotesOf = (list: typeof written) => list.map((v) => ({ country: v.country, language: v.language, text: v.quotes!.join('\n……\n') }));
  const alike = written.filter((v) => v.result === 'same');
  const different = written.filter((v) => v.result === 'different');
  const groups: NonNullable<typeof wordings> = wordings ?? different.map((v) => ({ countries: [v.country], statement: '', conditions: '' }));
  return [
    { countries: [own, ...alike.map((v) => v.country)], source: versions.source, statement: record.statement, conditions: record.conditions ?? '', requiredMeasure: record.required_measure ?? '', quotes: [{ country: own, language: quote?.language, text: quote?.text ?? '' }, ...quotesOf(alike)], problems: [] },
    ...groups.map((g) => {
      const list = different.filter((v) => g.countries.includes(v.country));
      return { countries: g.countries, statement: g.statement, conditions: g.conditions, requiredMeasure: g.requiredMeasure ?? '', source: list[0]!.source, quotes: quotesOf(list), problems: list.flatMap((v) => v.problem ?? []) };
    }),
  ];
}
export const namesOf = (countries: string[]) => countries.map(countryName).join('、');
/** 各写一条时，在适用条件里写明依据哪几国 */
export const boundTo = (countries: string[], conditions: string) => {
  const by = `依据${namesOf(countries)}的原文`;
  return !conditions || conditions.startsWith('UNKNOWN') ? `${by}（原文没有写明适用条件）` : `${conditions}；${by}`;
};
/** 权利要求里提到别的权利要求的那几个字 */
export const citingWords = (text: string): string[] => {
  const found = /^The\s[^,，]*?claims?\s*\d+/u.exec(text) ?? /(?:claims?|权利要求|權利要求|請求項|请求项|청구항|제)\s*\p{Nd}+\s*(?:項|项|항)?/iu.exec(text);
  return found ? [found[0]] : [];
};
