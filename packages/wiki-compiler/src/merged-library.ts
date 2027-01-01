// 记录里的用语换成归并以后的样子，供比对、整理查询用的表和写页面。只用来看，不能拿它改记录

import { mergeElement, type MergedTerms, mergeTerms, type StructureTerm, type TermPresence } from '@mech-design/shared';
import { COMMON, type Library } from './library.ts';

interface Merged { library: Library; idOf: MergedTerms['idOf'] }
const merged = new WeakMap<Library, Merged>();

/** 结构方案选用的用语算已确认；选的是其他名称的，确认的是标准名称 */
export function citedTerms(library: Library): Set<string> {
  const all = new Map([...library.vocabularies.values()].flatMap((v) => v.terms).map((t) => [t.id, t]));
  return new Set(library.knowledge.flatMap((k) => Object.keys(k.record.structure_terms ?? {})).map((id) => all.get(id)?.same_as ?? id));
}

function merge(library: Library): Merged {
  const cited = citedTerms(library);
  const all = [...library.vocabularies.values()].flatMap((v) => v.terms);
  // 大多数时候没有变化，直接用原来的
  if (!all.some((t) => t.same_as || (t.candidate && cited.has(t.id)))) return { library, idOf: (id) => id };
  const confirmed = (terms: StructureTerm[]) => terms.map((t) => { if (!t.candidate || !cited.has(t.id)) return t; const { candidate: _, ...rest } = t; return rest; });
  const common = library.vocabularies.get(COMMON)?.terms ?? [];
  const views = new Map([...library.vocabularies].map(([id, v]) => [id, mergeTerms(confirmed(v.terms), id === COMMON ? [] : common)]));
  // 用语编号在全库里不重复
  const ids = new Map([...library.vocabularies].flatMap(([id, v]) => v.terms.map((t) => [t.id, views.get(id)!.idOf(t.id)])));
  const idOf = (id: string) => ids.get(id) ?? id;
  return {
    idOf,
    library: {
      ...library,
      vocabularies: new Map([...library.vocabularies].map(([id, v]) => [id, { ...v, terms: views.get(id)!.terms }])),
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
