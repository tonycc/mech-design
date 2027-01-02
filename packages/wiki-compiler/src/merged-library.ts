// 记录里的用语换成归并以后的样子，供比对、整理查询用的表和写页面。只用来看，不能拿它改记录

import { mergeElement, type MergedTerms, mergeTerms, type TermFamilies, type TermPresence } from '@mech-design/shared';
import type { Library } from './library.ts';

interface Merged { library: Library; idOf: MergedTerms['idOf'] }
const merged = new WeakMap<Library, Merged>();

/** 结构方案选用的用语算已确认；选的是其他名称的，确认的是标准名称 */
export function citedTerms(library: Library): Set<string> {
  const all = new Map(library.vocabulary.structure_terms.map((t) => [t.id, t]));
  return new Set(library.knowledge.flatMap((k) => Object.keys(k.record.structure_terms ?? {})).map((id) => all.get(id)?.same_as ?? id));
}

/** 每条用语被哪些家族用到 */
export function termFamilies({ families }: Pick<Library, 'families'>): TermFamilies {
  const found = new Map<string, Set<string>>();
  for (const f of families) for (const t of f.patents.flatMap((p) => p.record.independent_claims).flatMap((c) => c.elements).flatMap((e) => e.structure_terms)) found.set(t, (found.get(t) ?? new Set()).add(f.record.family_id));
  return found;
}

function merge(library: Library): Merged {
  const cited = citedTerms(library);
  const all = library.vocabulary.structure_terms.map((t) => { if (!t.candidate || !cited.has(t.id)) return t; const { candidate: _, ...rest } = t; return rest; });
  const { terms: merged, idOf } = mergeTerms(all, termFamilies(library));
  // 大多数时候没有变化，直接用原来的
  if (merged === all && all.every((t, i) => t === library.vocabulary.structure_terms[i])) return { library, idOf };
  // 所含零件也换成标准名称的编号
  const terms = merged.map((t) => (t.includes.some((id) => idOf(id) !== id) ? { ...t, includes: [...new Set(t.includes.map(idOf))].filter((id) => id !== t.id) } : t));
  return {
    idOf,
    library: {
      ...library,
      vocabulary: { ...library.vocabulary, structure_terms: terms },
      families: library.families.map((f) => ({ ...f, patents: f.patents.map((p) => ({ ...p, record: { ...p.record, independent_claims: p.record.independent_claims.map((c) => ({ ...c, elements: c.elements.map((e) => mergeElement(e, idOf)) })) } })) })),
      knowledge: library.knowledge.map((k) => (k.record.structure_terms ? { ...k, record: { ...k.record, structure_terms: Object.fromEntries(Object.entries(k.record.structure_terms).map(([id, presence]) => [idOf(id), presence])) as Record<string, TermPresence> } } : k)),
    },
  };
}
function read(library: Library): Merged {
  let found = merged.get(library);
  if (!found) {
    found = merge(library);
    merged.set(library, found);
    merged.set(found.library, { library: found.library, idOf: found.idOf });
  }
  return found;
}
export const mergedLibrary = (library: Library): Library => read(library).library;
/** 用语编号归并以后是哪一条 */
export const mergedId = (library: Library, id: string): string => read(library).idOf(id);
