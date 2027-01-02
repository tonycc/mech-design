import type { Comparison } from '@mech-design/shared';
import { CHOICE_NOTE, isChoice } from '@mech-design/shared/labels';
import { isConfirmed, shortTerm } from './state.ts';

const join = (claims: string[][]) => [...new Set(claims.map((terms) => terms.map(shortTerm).join('、')))].filter(Boolean).join('；');
/** 得出结论的原因：同一权利要求的用语用顿号连，不同权利要求用分号隔开 */
export const decisiveTerms = (c: Comparison) => c.equivalenceRisk ?? `${join(c.claims.map((x) => x.terms))}${isChoice(c) ? `（${CHOICE_NOTE}）` : ''}`;

/** 各国结果的格子窄，没有人确认过的名称只写个数 */
export function decisiveSummary(c: Comparison): string {
  if (c.equivalenceRisk) return c.equivalenceRisk;
  const waiting = new Set(c.claims.flatMap((x) => x.terms.filter((t) => !isConfirmed(t))));
  return [join(c.claims.map((x) => x.terms.filter(isConfirmed))), waiting.size ? `没有确认的名称 ${waiting.size} 个` : ''].filter(Boolean).join('；');
}
