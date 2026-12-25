// 处理候选用语：转为正式用语，或并入已有用语。改动写入 records/ 所在的仓库并发布

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, schema, UserError, withFetchLock } from '@mech-design/server';
import { narrowerTerms, normalizeSearch, type PatentRecord, type StructureTerm, type TermDecision } from '@mech-design/shared';
import { isMap, isSeq, parseDocument, Scalar, type YAMLMap, YAMLSeq } from 'yaml';
import { checkLibrary } from './check.ts';
import { type Changes, tryChanges, write } from './family-records.ts';
import { COMMON, type Library, readLibrary } from './library.ts';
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
  for (const { id, kind, name, key } of terms) list.add(doc.createNode({ id, kind, name, key, candidate: true }, { flow: true }));
  changes.set(file, doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
}

/** 一件专利换掉或去掉要件后，只有旧要件用过、现在全库都没有用到的候选用语，一并从用语表删去 */
export function dropUnusedTerms(root: string, library: Library, changes: Changes, before: PatentRecord, after: PatentRecord['independent_claims']): void {
  const termsOf = (claims: PatentRecord['independent_claims']) => claims.flatMap((c) => c.elements.flatMap((e) => e.structure_terms));
  const others = library.families.flatMap((f) => f.patents).filter((p) => p.record.doc_id !== before.doc_id).flatMap((p) => termsOf(p.record.independent_claims));
  const used = new Set([...termsOf(after), ...others, ...library.knowledge.flatMap((k) => Object.keys(k.record.structure_terms ?? {}))]);
  for (const id of new Set(termsOf(before.independent_claims))) {
    const found = used.has(id) ? undefined : findTerm(library, id);
    if (found?.term.candidate) editTerm(root, changes, found.packageId, id, (_, list, index) => list.delete(index));
  }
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

/** 全部合格才写入，写入后立即发布 */
export async function resolveTerm({ db, root }: { db: Db; root: string }, id: string, { into }: TermDecision): Promise<void> {
  await withFetchLock(db, async (alive) => {
    const library = readLibrary(root);
    const existing = checkLibrary(library).filter((i) => i.level === 'error');
    const list = (issues: typeof existing) => issues.map((e) => `${e.where}  ${e.message}`).join('\n');
    if (existing.length) throw new UserError(`现有记录有 ${existing.length} 处不合格，请先改好：\n${list(existing)}`);
    const candidate = findTerm(library, id);
    const publish = async () => {
      try {
        await importLibrary(db, readLibrary(root));
      } catch (e) {
        console.error(e);
        throw new UserError('记录已改好，但没有发布。请排除启动门户的窗口里的报错，再保存一次，或运行 pnpm records:import');
      }
    };
    if (!candidate?.term.candidate) {
      // 库里还是候选，说明上次改好了记录却没能发布，这次补上
      const waiting = (await db.select().from(schema.domainVocabularies)).flatMap((v) => v.structureTerms).find((t) => t.id === id && t.candidate);
      if (!waiting) throw new UserError('这条候选用语已经处理过，请刷新页面');
      await publish();
      const same = into === null ? candidate !== undefined : !candidate && findTerm(library, into)?.term.synonyms.includes(waiting.name);
      if (!same) throw new UserError('这条候选用语上次已按另一种方式处理，现已发布，请刷新页面查看');
      return;
    }

    const changes: Changes = new Map();
    for (const { where, record } of library.families.flatMap((f) => f.patents)) {
      if (record.independent_claims.some((c) => c.elements.some((e) => e.term_doubts?.some((d) => d.term === id)))) changes.set(where, dropDoubts(readFileSync(join(root, where), 'utf8'), id));
    }
    if (into === null) editTerm(root, changes, candidate.packageId, id, (map) => map.delete('candidate'));
    else planMerge(root, library, candidate, into, changes);
    const errors = tryChanges(root, changes);
    if (errors.length) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${list(errors)}`);
    alive();
    write(root, changes);
    await publish();
  });
}
