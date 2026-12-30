import type { Comparison } from '@mech-design/shared';
import { CHOICE_NOTE, isChoice } from '@mech-design/shared/labels';
import { isCandidate, shortTerm } from './state.ts';

const join = (claims: string[][]) => [...new Set(claims.map((terms) => terms.map(shortTerm).join('、')))].filter(Boolean).join('；');
/** 得出结论的原因：同一权利要求的用语用顿号连，不同权利要求用分号隔开 */
export const decisiveTerms = (c: Comparison) => c.equivalenceRisk ?? `${join(c.claims.map((x) => x.terms))}${isChoice(c) ? `（${CHOICE_NOTE}）` : ''}`;

/** 没有写明的用语里有候选的，处理以后才能比对清楚 */
export const waitsForTerms = (c: Comparison) => c.verdict === 'depends' && !c.equivalenceRisk && c.claims.some((x) => x.terms.some(isCandidate));

/** 部位页的格子窄，候选用语只写个数 */
export function decisiveSummary(c: Comparison): string {
  if (c.equivalenceRisk) return c.equivalenceRisk;
  const waiting = new Set(c.claims.flatMap((x) => x.terms.filter(isCandidate)));
  return [join(c.claims.map((x) => x.terms.filter((t) => !isCandidate(t)))), waiting.size ? `候选用语 ${waiting.size} 个` : ''].filter(Boolean).join('；');
}
