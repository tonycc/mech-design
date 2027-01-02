// 改用语表：新增、删去没有用到的，和拆开归并错的名称

import { type Db, type Handler, UserError } from '@mech-design/server';
import { type ChangeOf, type ClaimElement, narrowerTerms, normalizeSearch, type PatentRecord, recordHash, type StructureTerm, type TermSplit } from '@mech-design/shared';
import { listErrors, tryChanges } from './build-library.ts';
import { commitRecords, loadGood, withRecords } from './commit-records.ts';
import { COMMON, type Library } from './library.ts';
import { change, type Changes, contentAfter } from './records.ts';

function findTerm(library: Library, id: string): { packageId: string; term: StructureTerm } | undefined {
  for (const [packageId, { terms }] of library.vocabularies) {
    const term = terms.find((t) => t.id === id);
    if (term) return { packageId, term };
  }
  return undefined;
}

/** 改动用语表；同一张可以接着改 */
export function editTerms(library: Library, changes: Changes, packageId: string, edit: (terms: StructureTerm[]) => StructureTerm[]) {
  const now = contentAfter<{ structure_terms: StructureTerm[] }>(changes, library, 'domain', packageId);
  // 通用用语表要到有了第一条通用用语才有
  if (!now && packageId !== COMMON) throw new UserError(`没有品类 ${packageId}`);
  change(changes, library, { kind: 'domain', id: packageId, domainId: packageId, content: { ...now, structure_terms: edit(now?.structure_terms ?? []) } });
}

/** 在用语表末尾新增用语，用模型取的名称 */
export const addTerms = (library: Library, changes: Changes, packageId: string, terms: StructureTerm[]) =>
  editTerms(library, changes, packageId, (list) => [...list, ...terms.map(({ id, kind, name, key }) => ({ id, kind, name, key, candidate: true as const, synonyms: [], includes: [] }))]);

const elementTerms = (claims: PatentRecord['independent_claims']) => claims.flatMap((c) => c.elements.flatMap((e) => e.structure_terms));
/** 从用语表删去 ids 里全库都没有用到的、由模型取名的用语，确认过的不删；还有其他名称归并在它下面的也不删。cited 是记录以外还在用的 */
function dropCandidates(library: Library, changes: Changes, ids: string[], patents: PatentRecord[], cited: string[]): string[] {
  const used = new Set([...cited, ...patents.flatMap((p) => elementTerms(p.independent_claims)), ...library.knowledge.flatMap((k) => Object.keys(k.record.structure_terms ?? {}))]);
  // 其他名称删去以后，它的标准名称也可能没有用处了
  const wanted = new Set(ids.flatMap((id) => [id, findTerm(library, id)?.term.same_as ?? []].flat()));
  const unused = (id: string) => !used.has(id) && wanted.has(id);
  const all = [...library.vocabularies.values()].flatMap((v) => v.terms);
  const dropped = [...wanted].flatMap((id) => {
    const found = unused(id) && !all.some((t) => t.same_as === id && !unused(t.id)) ? findTerm(library, id) : undefined;
    return found?.term.candidate ? [found] : [];
  });
  for (const { packageId, term } of dropped) editTerms(library, changes, packageId, (list) => list.filter((t) => t.id !== term.id));
  return dropped.map((d) => d.term.name);
}
/** 一件专利换掉或去掉技术特征后，只有旧技术特征用过、现在全库都没有用到的由模型取名的用语，一并从用语表删去。cited 是文档的结论用到的，只存在采集库里 */
export function dropUnusedTerms(library: Library, changes: Changes, before: PatentRecord, after: PatentRecord['independent_claims'], cited: string[]): void {
  const others = patentsOf(library).map((p) => p.record).filter((r) => r.doc_id !== before.doc_id);
  dropCandidates(library, changes, elementTerms(before.independent_claims), others, [...cited, ...elementTerms(after)]);
}
/** 文档的结论换掉后，只有旧结论用过的、由模型取名的用语一并删去，返回删去的叫法。别的用语写明包含它的也算在用 */
export function dropReplacedTerms(library: Library, changes: Changes, ids: string[], cited: string[]): string[] {
  const included = [...library.vocabularies.values()].flatMap((v) => v.terms).flatMap((t) => narrowerTerms(t, [...library.vocabularies.values()].flatMap((v) => v.terms)).map((n) => n.id));
  return dropCandidates(library, changes, ids, patentsOf(library).map((p) => p.record), [...cited, ...included]);
}

/** 逐个技术特征改动一件专利，可以接着以前的改动 */
function editElements(library: Library, changes: Changes, { packageId, record }: { packageId: string; record: PatentRecord }, edit: (element: ClaimElement) => ClaimElement): void {
  const now = contentAfter<PatentRecord>(changes, library, 'patent', record.doc_id)!;
  change(changes, library, { kind: 'patent', id: record.doc_id, domainId: packageId, content: { ...now, independent_claims: now.independent_claims.map((c) => ({ ...c, elements: c.elements.map(edit) })) } });
}
/** 用语处理后，删去复核对它的疑问 */
function dropDoubts({ term_doubts: doubts, ...element }: ClaimElement, term: string): ClaimElement {
  const left = doubts?.filter((d) => d.term !== term);
  return left?.length ? { ...element, term_doubts: left } : element;
}

function planMerge(library: Library, candidate: { packageId: string; term: StructureTerm }, into: string, changes: Changes): void {
  const { packageId, term } = candidate;
  const target = findTerm(library, into);
  if (!target) throw new UserError('要并入的用语已不存在，请刷新后重试');
  if (target.term.candidate) throw new UserError(`“${target.term.name}”也是候选用语，请先处理它`);
  if (target.packageId !== packageId && target.packageId !== COMMON) throw new UserError(`“${target.term.name}”属于另一品类，不能并入`);
  const callings = [term.name, ...term.synonyms];
  // 逐层往下找全：并入上层用语会让两条用语互相包含。通用用语在每个品类里都会用到，逐个品类查
  const common = library.vocabularies.get(COMMON)?.terms ?? [];
  const scopes = target.packageId === COMMON ? [...library.vocabularies.values()].map((v) => [...v.terms, ...common]) : [[...library.vocabularies.get(target.packageId)!.terms, ...common]];
  const parts = new Set(scopes.flatMap((terms) => [target.term, ...narrowerTerms(target.term, terms)]).flatMap((t) => t.includes).map(normalizeSearch));
  const part = [...callings, ...(term.short_name ? [term.short_name] : [])].find((c) => parts.has(normalizeSearch(c)));
  if (part) throw new UserError(`“${part}”是“${target.term.name}”所含的零件，范围更小，不能并入，请作为新用语`);

  // 归并在它下面的名称，跟着归到目标下面；目标在通用用语表里或不是零件的，不能归并，恢复为单独的名称。目标自己归并在它下面的，也恢复
  const follows = target.packageId === packageId && target.term.kind === '零件';
  editTerms(library, changes, packageId, (list) => list.filter((t) => t.id !== term.id).map((t) => {
    if (t.same_as !== term.id) return t;
    const { same_as: _, ...rest } = t;
    return follows && t.id !== into ? { ...rest, same_as: into } : rest;
  }));
  // 简称不并入：同义叫法会拿去查原文，太短的词会带出不相干的专利
  editTerms(library, changes, target.packageId, (list) => list.map((t) => (t.id === into ? { ...t, synonyms: [...t.synonyms, ...new Set(callings)] } : t)));
  for (const patent of patentsOf(library)) {
    if (!elementTerms(patent.record.independent_claims).includes(term.id)) continue;
    editElements(library, changes, patent, (e) => ({ ...e, structure_terms: [...new Set(e.structure_terms.map((t) => (t === term.id ? into : t)))] }));
  }
}

const patentsOf = (library: Library) => library.families.flatMap((f) => f.patents.map(({ record }) => ({ packageId: f.packageId, record })));
/** 复核对这条用语的疑问，各写明是哪个技术特征 */
const doubtsOn = (library: Library, id: string) =>
  patentsOf(library).flatMap(({ record }) => record.independent_claims.flatMap((c) => c.elements.flatMap((e) => (e.term_doubts ?? []).filter((d) => d.term === id).map((d) => `${record.doc_id} ${e.id} ${d.problem}`))));
/** 处理时所依据的定义。目标的同义叫法会随其他并入增加，后来自动归并或拆开的也不改定义，都不算 */
const termBase = ({ same_as: _, apart: __, ...term }: StructureTerm, target: StructureTerm | undefined) => recordHash([term, target ? [target.id, target.kind, target.name, target.includes] : null]);

/** 以前处理候选用语留下的改动，现在不再新增；还没有发布的仍可以发布或撤回 */
export function applyTerm(library: Library, { target: id, payload: { into, doubts }, baseHash }: Omit<ChangeOf<'term'>, 'id'>): Changes {
  const candidate = findTerm(library, id);
  const target = into ? findTerm(library, into.id)?.term : undefined;
  if (!candidate?.term.candidate) throw new UserError(candidate ? '已经是正式用语' : '候选用语已经不在，可能随重新拆解删去了');
  const changes: Changes = new Map();
  for (const patent of patentsOf(library)) {
    if (patent.record.independent_claims.some((c) => c.elements.some((e) => e.term_doubts?.some((d) => d.term === id)))) editElements(library, changes, patent, (e) => dropDoubts(e, id));
  }
  if (into) planMerge(library, candidate, into.id, changes);
  else editTerms(library, changes, candidate.packageId, (list) => list.map((t) => { if (t.id !== id) return t; const { candidate: _, same_as: __, ...rest } = t; return rest; }));
  if (termBase(candidate.term, target) !== baseHash) throw new UserError('处理以后，用语的定义又变了');
  // 处理后疑问就不再显示，没人看过的不能一起删掉
  const unseen = doubtsOn(library, id).filter((d) => !doubts.includes(d));
  if (unseen.length) throw new UserError(`处理以后，复核又有新的疑问：${unseen.join('；')}`);
  return changes;
}

/** 从标准名称 id 下拆开几个名称，恢复为单独的用语；两边都记下，以后不再自动归并 */
export function applyTermSplit(library: Library, { target: id, payload: { names } }: Pick<ChangeOf<'term_split'>, 'target' | 'payload'>): Changes {
  const found = findTerm(library, id);
  if (!found || found.term.same_as) throw new UserError('这条标准用语已经变了，请刷新页面');
  const terms = library.vocabularies.get(found.packageId)!.terms;
  const aliases = terms.filter((t) => t.same_as === id);
  const leaving = new Set(aliases.filter((t) => names.includes(t.name)).map((t) => t.id));
  const held = [found.term, ...aliases];
  const gone = names.find((n) => !aliases.some((t) => t.name === n) && !held.some((t) => t.synonyms.includes(n)));
  if (gone !== undefined) throw new UserError(`“${gone}”已经不在“${found.term.name}”下面，请刷新页面`);
  const staying = held.filter((t) => !leaving.has(t.id)).map((t) => t.name);
  const add = (t: StructureTerm, more: string[]) => ({ ...t, apart: [...new Set([...(t.apart ?? []), ...more])] });
  const changes: Changes = new Map();
  editTerms(library, changes, found.packageId, (list) => list.map((t) => {
    if (!held.some((h) => h.id === t.id)) return t;
    const own = { ...t, synonyms: t.synonyms.filter((n) => !names.includes(n)) };
    if (!leaving.has(t.id)) return add(own, names);
    const { same_as: _, ...rest } = own;
    return add(rest, staying);
  }));
  return changes;
}

/** 拆开几个名称，立即生效 */
export const splitTerm = ({ db, root }: { db: Db; root: string }, id: string, { names }: TermSplit, { by }: Handler): Promise<void> =>
  withRecords(db, async (alive) => {
    const library = await loadGood({ db, root });
    const changes = applyTermSplit(library, { target: id, payload: { names } });
    const errors = tryChanges(library, changes);
    if (errors.length) throw new UserError(`没有拆开，改动后有 ${errors.length} 处不合格：\n${listErrors(errors)}`);
    await commitRecords({ db, root, alive }, library, changes, { action: '拆开名称', by, words: { action: '拆开', untouched: '名称仍列在一起' } });
  });
