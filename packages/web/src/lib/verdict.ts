import type { Comparison } from '@mech-design/shared';
import { shortTerm } from './state.ts';

/** 得出结论的原因：同一权利要求的用语用顿号连，不同权利要求用分号隔开 */
export const decisiveTerms = (c: Comparison) =>
  c.equivalenceRisk ?? [...new Set(c.claims.map((x) => x.terms.map(shortTerm).join('、')))].filter(Boolean).join('；');
