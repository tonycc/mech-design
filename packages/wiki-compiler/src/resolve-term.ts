// 处理候选用语：转为正式用语，或并入已有用语。先存为待发布的改动，由平台负责人在“发布更新”页确认后才写入 records/

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, type Handler, pendingChanges, saveTermChange, schema, UserError } from '@mech-design/server';
import { type ChangeOf, narrowerTerms, normalizeSearch, type PatentRecord, recordHash, type StructureTerm, type TermDecision } from '@mech-design/shared';
import { isMap, isSeq, parseDocument, Scalar, type YAMLMap, YAMLSeq } from 'yaml';
import { withRecords } from './commit-records.ts';
import { type Changes, readGood } from './family-records.ts';
import { COMMON, type Library } from './library.ts';
import { mustApply } from './publish-changes.ts';
import { importLibrary } from './sync-index.ts';

const termsFile = (packageId: string) => (packageId === COMMON ? 'common/structure_terms.yaml' : `domains/${packageId}/domain_schema.yaml`);

function findTerm(library: Library, id: string): { packageId: string; term: StructureTerm } | undefined {
  for (const [packageId, { terms }] of library.vocabularies) {
    const term = terms.find((t) => t.id === id);
    if (term) return { packageId, term };
  }
  return undefined;
}

/** 改动用语表里的一条；同一个文件可以接着改，注释保留 */
function editTerm(root: string, changes: Changes, packageId: string, id: string, change: (term: YAMLMap, list: YAMLSeq, index: number) => void) {
  const file = termsFile(packageId);
  const doc = parseDocument(changes.get(file) ?? readFileSync(join(root, file), 'utf8'));
  const list = doc.get('structure_terms') as YAMLSeq;
  const index = list.items.findIndex((t) => isMap(t) && t.get('id') === id);
  change(list.items[index] as YAMLMap, list, index);
  changes.set(file, doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
}

/** 在用语表末尾新增候选用语 */
export function addTerms(root: string, changes: Changes, packageId: string, terms: StructureTerm[]) {
  const file = termsFile(packageId);
  const doc = parseDocument(changes.get(file) ?? readFileSync(join(root, file), 'utf8'));
  const list = doc.get('structure_terms') as YAMLSeq;
  // 新品类写的是 []，不改的话全部用语会排在一行里
  if (!list.items.length) list.flow = false;
  for (const { id, kind, name, key } of terms) list.add(doc.createNode({ id, kind, name, key, candidate: true }, { flow: true }));
  changes.set(file, doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
}

const elementTerms = (claims: PatentRecord['independent_claims']) => claims.flatMap((c) => c.elements.flatMap((e) => e.structure_terms));
/** 从用语表删去 ids 里全库都没有用到的候选用语，正式用语不删。cited 是记录以外还在用的 */
function dropCandidates(root: string, library: Library, changes: Changes, ids: string[], patents: PatentRecord[], cited: string[]): string[] {
  const used = new Set([...cited, ...patents.flatMap((p) => elementTerms(p.independent_claims)), ...library.knowledge.flatMap((k) => Object.keys(k.record.structure_terms ?? {}))]);
  const dropped = [...new Set(ids)].flatMap((id) => { const found = used.has(id) ? undefined : findTerm(library, id); return found?.term.candidate ? [found] : []; });
  for (const { packageId, term } of dropped) editTerm(root, changes, packageId, term.id, (_, list, index) => list.delete(index));
  return dropped.map((d) => d.term.name);
}
/** 一件专利换掉或去掉要件后，只有旧要件用过、现在全库都没有用到的候选用语，一并从用语表删去。cited 是文档的结论用到的，只存在采集库里 */
export function dropUnusedTerms(root: string, library: Library, changes: Changes, before: PatentRecord, after: PatentRecord['independent_claims'], cited: string[]): void {
  const others = patentsOf(library).map((p) => p.record).filter((r) => r.doc_id !== before.doc_id);
  dropCandidates(root, library, changes, elementTerms(before.independent_claims), others, [...cited, ...elementTerms(after)]);
}
/** 文档的结论换掉后，只有旧结论用过的候选用语一并删去，返回删去的叫法。别的用语写明包含它的也算在用 */
export function dropReplacedTerms(root: string, library: Library, changes: Changes, ids: string[], cited: string[]): string[] {
  const included = [...library.vocabularies.values()].flatMap((v) => v.terms).flatMap((t) => narrowerTerms(t, [...library.vocabularies.values()].flatMap((v) => v.terms)).map((n) => n.id));
  return dropCandidates(root, library, changes, ids, patentsOf(library).map((p) => p.record), [...cited, ...included]);
}

/** 把一件专利里的用语编号换掉，只动写用语的那几处，其余排版和注释不变 */
function replaceInPatent(source: string, from: string, to: string): string {
  const spots: { start: number; end: number; text: string }[] = [];
  const claims = parseDocument(source).get('independent_claims');
  for (const claim of isSeq(claims) ? claims.items : []) {
    const elements = isMap(claim) ? claim.get('elements') : undefined;
    for (const element of isSeq(elements) ? elements.items : []) {
      const terms = isMap(element) ? element.get('structure_terms') : undefined;
      if (!isSeq(terms)) continue;
      const items = terms.items as Scalar[];
      let present = items.some((t) => t.value === to);
      const extra: Scalar[] = [];
      for (const item of items.filter((t) => t.value === from)) {
        if (present) extra.push(item);
        else spots.push({ start: item.range![0], end: item.range![1], text: to });
        present = true;
      }
      if (!extra.length) continue;
      if (terms.flow) {
        const [start, end] = terms.range!;
        const kept = new Set(items.map((t) => (t.value === from ? to : String(t.value))));
        const own = spots.findIndex((s) => s.start >= start && s.end <= end);
        if (own >= 0) spots.splice(own, 1);
        spots.push({ start, end, text: `[${[...kept].join(', ')}]` });
      } else {
        // 分行书写的一条占一行，整行删掉
        for (const { range } of extra) {
          const next = source.indexOf('\n', range![1]);
          spots.push({ start: source.lastIndexOf('\n', range![0]) + 1, end: next < 0 ? source.length : next + 1, text: '' });
        }
      }
    }
  }
  return spots.sort((a, b) => b.start - a.start).reduce((out, s) => out.slice(0, s.start) + s.text + out.slice(s.end), source);
}

/** 用语处理后，删去复核对它的疑问；其余排版和注释不变 */
function dropDoubts(source: string, term: string): string {
  const cuts: { start: number; end: number }[] = [];
  /** 从所在行的开头删到内容最后一行的结尾 */
  const lines = (from: number, to: number) => {
    const next = source.indexOf('\n', source.slice(0, to).trimEnd().length);
    cuts.push({ start: source.lastIndexOf('\n', from) + 1, end: next < 0 ? source.length : next + 1 });
  };
  const doc = parseDocument(source);
  const claims = doc.get('independent_claims');
  let flow = false;
  for (const claim of isSeq(claims) ? claims.items : []) {
    const elements = isMap(claim) ? claim.get('elements') : undefined;
    for (const element of isSeq(elements) ? elements.items : []) {
      const doubts = isMap(element) ? element.get('term_doubts') : undefined;
      if (!isMap(element) || !isSeq(doubts)) continue;
      const mine = doubts.items.filter((d) => isMap(d) && d.get('term') === term) as YAMLMap[];
      if (!mine.length) continue;
      const pair = element.items.find((p) => (p.key as Scalar).value === 'term_doubts')!;
      const only = mine.length === doubts.items.length;
      // 写在一行里的，或它是要件的第一项的，不能按行删
      flow ||= Boolean(element.flow) || (only ? element.items[0] === pair : Boolean(doubts.flow));
      if (only) lines((pair.key as Scalar).range![0], doubts.range![1]);
      else for (const d of mine) lines(d.range![0], d.range![1]);
      if (only) element.delete('term_doubts');
      else doubts.items = doubts.items.filter((d) => !mine.includes(d as YAMLMap));
    }
  }
  if (flow) return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  return cuts.sort((a, b) => b.start - a.start).reduce((out, c) => out.slice(0, c.start) + out.slice(c.end), source);
}

function planMerge(root: string, library: Library, candidate: { packageId: string; term: StructureTerm }, into: string, changes: Changes): void {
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

  editTerm(root, changes, packageId, term.id, (_, list, index) => list.delete(index));
  editTerm(root, changes, target.packageId, into, (map) => {
    let synonyms = map.get('synonyms');
    if (!isSeq(synonyms)) {
      synonyms = new YAMLSeq();
      (synonyms as YAMLSeq).flow = true;
      map.set('synonyms', synonyms);
    }
    // 简称不并入：同义叫法会拿去查原文，太短的词会带出不相干的专利
    for (const calling of new Set(callings)) {
      const value = new Scalar(calling);
      value.type = Scalar.QUOTE_DOUBLE;
      (synonyms as YAMLSeq).add(value);
    }
  });
  for (const { where, record } of library.families.flatMap((f) => f.patents)) {
    if (!record.independent_claims.some((c) => c.elements.some((e) => e.structure_terms.includes(term.id)))) continue;
    changes.set(where, replaceInPatent(changes.get(where) ?? readFileSync(join(root, where), 'utf8'), term.id, into));
  }
}

const patentsOf = (library: Library) => library.families.flatMap((f) => f.patents);
/** 复核对这条用语的疑问，各写明是哪个要件 */
const doubtsOn = (library: Library, id: string) =>
  patentsOf(library).flatMap(({ record }) => record.independent_claims.flatMap((c) => c.elements.flatMap((e) => (e.term_doubts ?? []).filter((d) => d.term === id).map((d) => `${record.doc_id} ${e.id} ${d.problem}`))));
/** 处理时所依据的定义。目标的同义叫法会随其他并入增加，不算 */
const termBase = (term: StructureTerm, target: StructureTerm | undefined) => recordHash([term, target ? [target.id, target.kind, target.name, target.includes] : null]);

export function applyTerm(root: string, library: Library, { target: id, payload: { into, doubts }, baseHash }: Omit<ChangeOf<'term'>, 'id'>): Changes {
  const candidate = findTerm(library, id);
  const target = into ? findTerm(library, into.id)?.term : undefined;
  if (!candidate?.term.candidate) throw new UserError(candidate ? '已经是正式用语' : '候选用语已经不在，可能随重新拆解删去了');
  const changes: Changes = new Map();
  for (const { where, record } of patentsOf(library)) {
    if (record.independent_claims.some((c) => c.elements.some((e) => e.term_doubts?.some((d) => d.term === id)))) changes.set(where, dropDoubts(readFileSync(join(root, where), 'utf8'), id));
  }
  if (into) planMerge(root, library, candidate, into.id, changes);
  else editTerm(root, changes, candidate.packageId, id, (map) => map.delete('candidate'));
  if (termBase(candidate.term, target) !== baseHash) throw new UserError('处理以后，用语的定义又变了');
  // 处理后疑问就不再显示，没人看过的不能一起删掉
  const unseen = doubtsOn(library, id).filter((d) => !doubts.includes(d));
  if (unseen.length) throw new UserError(`处理以后，复核又有新的疑问：${unseen.join('；')}`);
  return changes;
}

/** 存为待发布的改动 */
export const resolveTerm = ({ db, root }: { db: Db; root: string }, id: string, { into }: TermDecision, handler: Handler): Promise<void> =>
  withRecords({ db, root }, async () => {
    const library = readGood(root);
    const term = findTerm(library, id)?.term;
    if (!term?.candidate) {
      // 库里还是候选的，说明文件改过却没有发布，补上
      if ((await db.select().from(schema.domainVocabularies)).some((v) => v.structureTerms.some((t) => t.id === id && t.candidate))) await importLibrary(db, library);
      throw new UserError('这条候选用语已经处理过，请刷新页面');
    }
    if ((await pendingChanges(db)).some((c) => c.kind === 'term' && c.target === id)) throw new UserError(`“${term.name}”已经处理过，正等着发布，请刷新页面`);
    const target = into === null ? undefined : findTerm(library, into)?.term;
    if (into !== null && !target) throw new UserError('要并入的用语已不存在，请刷新后重试');
    const change = { kind: 'term' as const, target: id, title: term.name, payload: { into: target ? { id: target.id, name: target.name } : null, doubts: doubtsOn(library, id) }, baseHash: termBase(term, target), ...handler };
    mustApply(library, [change]);
    await saveTermChange(db, change);
  });
