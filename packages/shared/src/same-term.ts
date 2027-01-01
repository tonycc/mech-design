// 同一个零件的几个名称归并以后的样子。记录里只在用语上用 same_as 指明标准名称，技术特征仍写原来的用语；比对、查找和显示前都经过这里换算，所以拆开时不用改专利

import type { StructureTerm } from './domain.ts';
import type { ClaimElement } from './patent.ts';

export interface MergedTerms {
  terms: StructureTerm[];
  /** 换成归并以后的编号；没有归并的是它自己 */
  idOf: (id: string) => string;
}

/** 零件名后面紧跟这些字的，多半是另一个没有登记的零件，如“销盖”后面是“板”，不换；少换一处只是少合并一条。“套”“环”“盖”等也作动词的不列 */
const LONGER = /^(?:[板件座孔槽圈块体壳杆柱筒轮齿钉栓簧]|轴(?![向线]))/;
/** 把描述里的零件名换成标准名称。从长到短对照全部零件名，免得换到另一个零件名的中间 */
function renamer(parts: StructureTerm[], nameOf: (t: StructureTerm) => string): (text: string) => string {
  const names = new Map(parts.flatMap((t) => [t.name, ...t.synonyms].map((n) => [n, t.same_as ? nameOf(t) : n] as const)));
  if (![...names].some(([from, to]) => from !== to)) return (text) => text;
  const sorted = [...names.keys()].sort((a, b) => b.length - a.length);
  return (text) => {
    let result = '';
    for (let i = 0; i < text.length;) {
      const found = sorted.find((n) => text.startsWith(n, i));
      result += found ? (LONGER.test(text.slice(i + found.length)) ? found : names.get(found)) : text[i];
      i += found?.length ?? 1;
    }
    return result;
  };
}

/** 一个品类的用语表归并以后的样子：其他名称并进标准名称；描述里的零件名换成标准名称，换完以后类型和名称都相同的合成一条。others 是同时可用的其他用语，它们的零件名也不能从中间换 */
export function mergeTerms(terms: StructureTerm[], others: StructureTerm[] = []): MergedTerms {
  if (!terms.some((t) => t.same_as)) return { terms, idOf: (id) => id };
  const byId = new Map(terms.map((t) => [t.id, t]));
  const standard = (t: StructureTerm) => (t.same_as ? byId.get(t.same_as) ?? t : t);
  const ids = new Map<string, string>();
  const groups = new Map<StructureTerm, StructureTerm[]>();
  for (const t of terms) {
    const into = standard(t);
    ids.set(t.id, into.id);
    if (into !== t) groups.set(into, [...(groups.get(into) ?? []), t]);
  }
  const rename = renamer([...terms, ...others].filter((t) => t.kind === '零件'), (t) => standard(t).name);
  const result: StructureTerm[] = [];
  const phrases = new Map<string, StructureTerm[]>();
  for (const t of terms) {
    if (t.kind === '零件') {
      if (standard(t) === t) result.push(withNames(t, t.name, groups.get(t) ?? []));
    } else {
      const key = `${t.kind} ${rename(t.name)}`;
      const same = phrases.get(key);
      if (same) same.push(t);
      else {
        const own = [t];
        phrases.set(key, own);
        // 先占住位置，先后与原来的用语表相同
        result.push(t);
      }
    }
  }
  for (const same of phrases.values()) {
    const at = result.indexOf(same[0]!);
    // 人确认过的名称不改；两条都确认过的，是人认为不同的，不合
    const confirmed = same.filter((t) => !t.candidate);
    if (confirmed.length > 1) {
      result.splice(at, 1, ...same);
      continue;
    }
    const into = confirmed[0] ?? same[0]!;
    for (const t of same) ids.set(t.id, into.id);
    result[at] = withNames(into, into.candidate ? rename(into.name) : into.name, same.filter((t) => t !== into));
  }
  return { terms: result, idOf: (id) => ids.get(id) ?? id };
}
function withNames(t: StructureTerm, name: string, others: StructureTerm[]): StructureTerm {
  if (!others.length && name === t.name) return t;
  const names = new Set([...t.synonyms, t.name, ...others.flatMap((o) => [o.name, ...o.synonyms])]);
  names.delete(name);
  return { ...t, name, synonyms: [...names] };
}

/** 技术特征里的用语换成归并以后的；复核的疑问照样保留 */
export function mergeElement(e: ClaimElement, idOf: MergedTerms['idOf']): ClaimElement {
  const terms = [...new Set(e.structure_terms.map(idOf))];
  if (terms.length === e.structure_terms.length && terms.every((t, i) => t === e.structure_terms[i])) return e;
  return { ...e, structure_terms: terms, ...(e.term_doubts ? { term_doubts: e.term_doubts.map((d) => ({ ...d, term: idOf(d.term) })) } : {}) };
}

export const TERM_VERDICTS = ['same', 'different', 'unsure'] as const;
export type TermVerdict = (typeof TERM_VERDICTS)[number];
/** 参加归并的一个零件名称。group 是现在的标准名称，没有归并的是它自己 */
export interface PartName {
  id: string;
  name: string;
  group: string;
  confirmed: boolean;
  /** 用到它的专利，和它们所在的家族；文档写它的出处编号 */
  patents: string[];
  families: string[];
}

/**
 * 把判为相同的名称分组，返回有变化的：名称编号 → 标准名称编号。一组里任意两个都须判为相同，至多一个是人确认过的。
 * 一个名称与几个互不相同的名称都判为相同时，先归同一家族各国的不同叫法，再归不同家族的；同一件专利里同时出现的两个名称多半是两个零件，排在最后
 */
export function groupParts(parts: PartName[], verdictOf: (a: string, b: string) => TermVerdict | undefined): Map<string, string> {
  const groupOf = new Map<string, PartName[]>();
  for (const p of parts) groupOf.set(p.id, parts.filter((x) => x.group === p.group));
  const shares = (a: string[], b: string[]) => a.some((x) => b.includes(x));
  const rank = (a: PartName, b: PartName) => (shares(a.patents, b.patents) ? 2 : shares(a.families, b.families) ? 0 : 1);
  const pairs = parts.flatMap((a, i) => parts.slice(i + 1).map((b) => ({ a, b }))).filter(({ a, b }) => verdictOf(a.id, b.id) === 'same')
    .map((x) => ({ ...x, rank: rank(x.a, x.b), uses: x.a.patents.length + x.b.patents.length }))
    .sort((x, y) => x.rank - y.rank || y.uses - x.uses);
  for (const { a, b } of pairs) {
    const [one, two] = [groupOf.get(a.id)!, groupOf.get(b.id)!];
    if (one === two) continue;
    const all = [...one, ...two];
    if (all.filter((p) => p.confirmed).length > 1 || one.some((x) => two.some((y) => verdictOf(x.id, y.id) !== 'same'))) continue;
    for (const p of all) groupOf.set(p.id, all);
  }
  const changed = new Map<string, string>();
  /** 已经定为其他名称的。件数相同时，名称里不含它们的优先，免得“甲”是标准名称，“甲的第一部分”却不是 */
  const aliases: string[] = [];
  const shortest = (group: PartName[]) => Math.min(...group.map((p) => p.name.length));
  for (const group of [...new Set(groupOf.values())].filter((g) => g.length > 1).sort((a, b) => shortest(a) - shortest(b))) {
    const odd = (p: PartName) => Number(aliases.some((n) => p.name !== n && p.name.includes(n)));
    const most = (list: PartName[]) => [...list].sort((a, b) => b.patents.length - a.patents.length || odd(a) - odd(b))[0];
    // 已经定下的标准名称不随件数变
    const into = group.find((p) => p.confirmed) ?? most(group.filter((p) => p.group === p.id && group.some((x) => x !== p && x.group === p.id))) ?? most(group)!;
    for (const p of group) {
      if (p !== into) aliases.push(p.name);
      if (p.group !== into.id) changed.set(p.id, into.id);
    }
  }
  return changed;
}
