import { choicesIn } from './claim-choice.ts';
import type { StructureTerm } from './domain.ts';
import type { CLAIM_KINDS, ClaimElement, PARSE_STATES } from './patent.ts';

export const TERM_PRESENCE = ['yes', 'no', 'unclear'] as const;
export type TermPresence = (typeof TERM_PRESENCE)[number];

/** 技术特征齐全、代理人判断、看具体结构、缺少技术特征、看原文。前四个的先后就是多条权利要求时的取舍顺序 */
export const VERDICTS = ['complete', 'counsel', 'depends', 'missing', 'see_text'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface Comparison {
  verdict: Verdict;
  /** 填了等同侵权风险时的原因 */
  equivalenceRisk?: string;
  /** 得出该结论的权利要求；terms 只列起决定作用的标准用语，elements 是用到它们的技术特征，附原文引文；choice 为原文是择一写法（甲或乙） */
  claims: { claimNo: number; terms: string[]; elements: { id: string; feature: string; quote: string; choice: boolean }[] }[];
  /** 引用其他主题和待人工确认的权利要求没有参与判断 */
  notCompared: number[];
}

interface Claim {
  claimNo: number;
  kind: (typeof CLAIM_KINDS)[number];
  elements: ClaimElement[] | null;
}

/** 这条用语所含的零件，逐层往下找全；不含自己。只按编号找，同名的不算 */
export function narrowerTerms(term: StructureTerm, terms: StructureTerm[]): StructureTerm[] {
  const found = new Set([term]);
  // 遍历 Set 时新加入的也会走到，已有的不会重复加入，所以互相包含也不会循环
  for (const { includes } of found) for (const t of terms) if (includes.includes(t.id)) found.add(t);
  found.delete(term);
  return [...found];
}

/** 同一份用语表只算一次：要拿每种结构对照几百件专利 */
const narrowerOf = new WeakMap<StructureTerm[], Map<string, string[]>>();
function allNarrower(terms: StructureTerm[]): Map<string, string[]> {
  const known = narrowerOf.get(terms) ?? new Map(terms.map((t) => [t.id, narrowerTerms(t, terms).map((n) => n.id)]));
  narrowerOf.set(terms, known);
  return known;
}

/** 有了具体零件就有上位用语；具体零件须判断的，没写明的上位用语也须判断 */
function withBroaderTerms(structureTerms: Record<string, TermPresence>, terms: StructureTerm[]): Record<string, TermPresence> {
  const result = { ...structureTerms };
  for (const [id, narrower] of allNarrower(terms)) {
    const parts = narrower.map((n) => structureTerms[n]);
    if (parts.includes('yes')) result[id] = 'yes';
    else if (parts.includes('unclear')) result[id] ??= 'unclear';
  }
  return result;
}

/** 哪些用语算与这种结构有关：它写明有没有的，连同各自的上位用语和所含零件。技术特征里一条也没有用到的家族，与它没有共同用语 */
export function relatedTerms(structureTerms: Record<string, TermPresence>, terms: StructureTerm[]): Set<string> {
  const own = Object.keys(structureTerms);
  const narrower = allNarrower(terms);
  return new Set([...own, ...own.flatMap((t) => narrower.get(t) ?? []), ...[...narrower].filter(([, parts]) => parts.some((p) => p in structureTerms)).map(([id]) => id)]);
}

/** 拿结构所含的标准用语逐条对照一件专利的独立权利要求。只比字面，“缺少技术特征”仍须看等同侵权。terms 是全部标准用语 */
export function compareStructure(
  structure: { structureTerms: Record<string, TermPresence>; equivalenceRisk: string | null },
  patent: { parseState: (typeof PARSE_STATES)[number]; claims: Claim[] },
  terms: StructureTerm[],
): Comparison {
  const presences = withBroaderTerms(structure.structureTerms, terms);
  const independent = patent.claims.filter((c) => c.kind === 'independent');
  const notCompared = patent.claims.filter((c) => c.kind === 'cross_reference' || c.kind === 'to_confirm').map((c) => c.claimNo);
  if (patent.parseState !== 'elements_done' || !independent.length || independent.some((c) => !c.elements?.length)) {
    return { verdict: 'see_text', claims: [], notCompared };
  }
  if (structure.equivalenceRisk) return { verdict: 'counsel', equivalenceRisk: structure.equivalenceRisk, claims: [], notCompared };

  const results = independent.map(({ claimNo, elements }) => {
    const all = elements!;
    const choices = choicesIn(all);
    const required = [...new Set(all.flatMap((e) => e.structure_terms))];
    // 原文写“甲或乙”的，没有甲仍可能符合；别的技术特征另外要求甲的才算缺少
    // 复核对用语有疑问的，也不能据此判为缺少
    const certain = (e: ClaimElement) => (choices.has(e) ? [] : e.structure_terms.filter((t) => !e.term_doubts?.some((d) => d.term === t)));
    const must = new Set(all.flatMap(certain));
    const lacks = (t: string) => presences[t] === 'no';
    // 没有甲，也就没有甲的各种具体零件
    const kinds = (t: string) => [t, ...(allNarrower(terms).get(t) ?? [])];
    const musts = (t: string) => kinds(t).some((k) => must.has(k));
    const decided = ([
      ['missing', (t) => lacks(t) && musts(t)], ['counsel', (t) => presences[t] === 'unclear'], ['depends', (t) => lacks(t) || presences[t] === undefined],
    ] as [Verdict, (term: string) => boolean][])
      .map(([verdict, test]) => ({ verdict, terms: required.filter(test) }))
      .find((r) => r.terms.length) ?? { verdict: 'complete' as const, terms: [] };
    return {
      ...decided,
      claimNo,
      elements: all
        .filter((e) => (decided.verdict === 'missing' ? decided.terms.some((t) => kinds(t).some((k) => certain(e).includes(k))) : e.structure_terms.some((t) => decided.terms.includes(t))))
        .map((e) => ({ id: e.id, feature: e.feature, quote: e.source_clause_quote, choice: choices.has(e) })),
    };
  });
  const verdict = VERDICTS.find((v) => results.some((r) => r.verdict === v))!;
  return { verdict, claims: results.filter((r) => r.verdict === verdict).map(({ claimNo, terms, elements }) => ({ claimNo, terms, elements })), notCompared };
}
