import type { CLAIM_KINDS, ClaimElement, PARSE_STATES } from './patent.ts';

export const TERM_PRESENCE = ['yes', 'no', 'unclear'] as const;
export type TermPresence = (typeof TERM_PRESENCE)[number];

/** 要件齐全、代理人判断、看具体结构、缺少要件、看原文。前四个的先后就是多条权利要求时的取舍顺序 */
export const VERDICTS = ['complete', 'counsel', 'depends', 'missing', 'see_text'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface Comparison {
  verdict: Verdict;
  /** 填了等同侵权风险时的原因 */
  equivalenceRisk?: string;
  /** 得出该结论的权利要求；terms 只列起决定作用的标准用语，elements 是用到它们的要件，附原文引文 */
  claims: { claimNo: number; terms: string[]; elements: { id: string; feature: string; quote: string }[] }[];
  /** 引用其他主题和待人工确认的权利要求没有参与判断 */
  notCompared: number[];
}

interface Claim {
  claimNo: number;
  kind: (typeof CLAIM_KINDS)[number];
  elements: ClaimElement[] | null;
}

/** 拿结构所含的标准用语逐条对照一件专利的独立权利要求。只比字面，“缺少要件”仍须看等同侵权 */
export function compareStructure(
  structure: { structureTerms: Record<string, TermPresence>; equivalenceRisk: string | null },
  patent: { parseState: (typeof PARSE_STATES)[number]; claims: Claim[] },
): Comparison {
  const independent = patent.claims.filter((c) => c.kind === 'independent');
  const notCompared = patent.claims.filter((c) => c.kind === 'cross_reference' || c.kind === 'to_confirm').map((c) => c.claimNo);
  if (patent.parseState !== 'elements_done' || !independent.length || independent.some((c) => !c.elements?.length)) {
    return { verdict: 'see_text', claims: [], notCompared };
  }
  if (structure.equivalenceRisk) return { verdict: 'counsel', equivalenceRisk: structure.equivalenceRisk, claims: [], notCompared };

  const results = independent.map(({ claimNo, elements }) => {
    const all = elements!;
    const terms = [...new Set(all.flatMap((e) => e.structure_terms))];
    const having = (presence: TermPresence | undefined) => terms.filter((t) => structure.structureTerms[t] === presence);
    const decided = ([['missing', 'no'], ['counsel', 'unclear'], ['depends', undefined]] as const)
      .map(([verdict, presence]) => ({ verdict: verdict as Verdict, terms: having(presence) }))
      .find((r) => r.terms.length) ?? { verdict: 'complete' as const, terms: [] };
    return {
      ...decided,
      claimNo,
      elements: all
        .filter((e) => e.structure_terms.some((t) => decided.terms.includes(t)))
        .map((e) => ({ id: e.id, feature: e.feature, quote: e.source_clause_quote })),
    };
  });
  const verdict = VERDICTS.find((v) => results.some((r) => r.verdict === v))!;
  return { verdict, claims: results.filter((r) => r.verdict === verdict).map(({ claimNo, terms, elements }) => ({ claimNo, terms, elements })), notCompared };
}
