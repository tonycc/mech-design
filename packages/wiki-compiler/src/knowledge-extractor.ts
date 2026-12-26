// 从一个专利家族提炼设计知识：说明书里的机理、失效模式、材料和公差，以及各国独立权利要求的差异（规避参考）。
// 每批做完就存进采集库，重试和来源更新时只做没有做过的。锁的用法与 process-document.ts 相同：调用模型时只占着任务，写入时才取抓取锁

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  countExtractedTries, type Db, type Extracted, type Extraction, extractionBasis, familiesInProgress, finishExtraction, getExtraction, type NewExtracted, pendingChanges, recordsInReview, reopenExtracted, listExtracted, listExtractions, enqueueExtraction, replaceExtracted,
  reservedRecordIds, reviveExtracted, saveExtracted, saveExtractedReviews, type Settled, updateExtraction, UserError,
} from '@mech-design/server';
import { type ConclusionDraft, countryName, isSameModel, type JobStep, KnowledgeRecord, type SourceQuote, stripBlank, textHash } from '@mech-design/shared';
import { stringify } from 'yaml';
import { type Comparison, differencesOf, isTemporary } from './claim-differences.ts';
import { commitRecords, withRecords } from './commit-records.ts';
import { compareVersions, differenceOf, joined, versionsOf } from './compare-versions.ts';
import { knowledgeHash, seenOf } from './content-hash.ts';
import { aroundQuotes, aroundRecord, checkAround, draftArounds, judgeArounds, reviseArounds } from './draft-around.ts';
import { type Changes, readGood, tryChanges } from './family-records.ts';
import { eachOf, modelsFor, reviewAll, toStore } from './ingest/conclusion-loop.ts';
import { auditConclusion, reclaim, toDraft, toRecord } from './ingest/document-audit.ts';
import { locate, type Passage } from './ingest/document-pages.ts';
import { editKnowledgeFile, type KnowledgeEdit, nextRecordId } from './ingest/manual-knowledge.ts';
import { type DocumentOptions, metricUnits, reasonsOf } from './ingest/process-document.ts';
import { ATTEMPTS, findRepeats, keyOf, type Known, pairsOf, reviewConclusions, reviseConclusions, splitBatch, type SplitContext } from './ingest/split-document.ts';
import { COMMON, type Family, type Library, type PatentFile, readLibrary } from './library.ts';
import { sourceState, sourceText } from './source-basis.ts';
import type { Ask } from './split-claims.ts';
import { staleNote } from './sync-index.ts';

export type ExtractOptions = Omit<DocumentOptions, 'pdf'>;

/** 一次给模型的字数；前后文、一条引文前后各给多少字 */
const CHUNK = 9000;
const CONTEXT = 400;
const AROUND_QUOTE = 1200;
/** 短到这样还处理不了的，不再分开 */
const SMALLEST = 2000;
const REVIEW_AT_ONCE = 8;
/** 每条要与各国逐一对照。一次最多这么多条，条数乘国家数也不超过 PAIRS_AT_ONCE，多了模型会超时 */
const COMPARE_AT_ONCE = 3;
const PAIRS_AT_ONCE = 8;
const TERMS_AT_ONCE = 10;
/** 给复核对照的已有设计知识，最相近的这么多条 */
const KNOWN_SHOWN = 30;
/** 提炼期间来源又变了，最多从头核对这么多次 */
const RESTARTS = 3;
/** 来源已经没有了的校验值 */
const GONE = 'gone';

const LANGUAGES = ['en', 'zh', 'ja', 'ko'];
/** 用哪一件的说明书。同族各件的说明书大体相同，只取一件；选定后只要还能用就不换 */
export function pickDescription(family: Family, chosen: string | null): PatentFile | undefined {
  const usable = family.patents.filter((p) => p.record.patent_right_type !== 'design' && p.text.description && !isTemporary(p.record));
  const rank = (p: PatentFile) => { const i = LANGUAGES.indexOf(p.record.text_language); return i < 0 ? LANGUAGES.length : i; };
  return usable.find((p) => p.record.doc_id === chosen) ?? [...usable].sort((a, b) => rank(a) - rank(b) || family.record.members.indexOf(a.record.doc_id) - family.record.members.indexOf(b.record.doc_id))[0];
}

interface Sentence { at: number; text: string; hash: string }
/** 按句切开，拼起来就是全文 */
export function sentencesOf(text: string): Sentence[] {
  const found: Sentence[] = [];
  let at = 0;
  for (const part of text.split(/(?<=[。！？])|(?<=[.!?]\s+)(?=[\p{Lu}\p{Lo}([])|(?<=\n)/u)) {
    for (let i = 0; i < part.length; i += CHUNK) {
      const own = part.slice(i, i + CHUNK);
      found.push({ at: at + i, text: own, hash: textHash(own) });
    }
    at += part.length;
  }
  return found;
}

interface Source {
  library: Library;
  family: Family;
  /** 写在哪个品类；共用的家族记在它所属的第一个品类 */
  domain: string;
  doc: { id: string; text: string; hash: string } | undefined;
  ctx: SplitContext | undefined;
  comparisons: Map<string, Comparison>;
  basis: string;
}
/** cited 是由人改以同族另一国为准的，所引说明书现在的校验值；没有时与以前算的相同，不会让已有的家族都重来 */
const basisOf = (doc: Source['doc'], comparisons: Source['comparisons'], cited: Record<string, string>) => extractionBasis(doc?.id ?? null, doc?.hash ?? null, { ...Object.fromEntries([...comparisons].map(([term, c]) => [term, c.hash])), ...cited });
function citedElsewhere(library: Library, family: Family, docId: string | undefined): Record<string, string> {
  if (!docId) return {};
  const sources = library.knowledge.flatMap((k) => Object.keys(k.record.source_basis?.texts ?? {})).filter((s) => isOwn(s, family) && patentOf(s) !== docId);
  return Object.fromEntries([...new Set(sources)].sort().map((s) => { const text = sourceText(library, s); return [s, text ? textHash(text) : GONE]; }));
}
function readSource(library: Library, familyId: string, chosen: string | null): Source | undefined {
  const family = library.families.find((f) => f.record.family_id === familyId);
  if (!family) return undefined;
  const domain = family.packageId === COMMON ? (family.patents.flatMap((p) => Object.keys(p.record.domain_slots))[0] ?? COMMON) : family.packageId;
  const picked = pickDescription(family, chosen);
  const text = picked?.text.description;
  const doc = picked && text ? { id: picked.record.doc_id, text, hash: textHash(text) } : undefined;
  const vocabulary = library.vocabularies.get(domain);
  const ctx: SplitContext | undefined = doc && picked && {
    patent: { language: picked.record.text_language }, format: 'txt', kind: 'paper', refId: doc.id, domain, title: family.record.title, metrics: metricUnits(library),
    pages: new Map([[1, { ...passage(doc.text), scanned: false }]]), slots: vocabulary?.componentSlots ?? [], symptoms: vocabulary?.symptoms ?? [],
  };
  // 没有正式编号可引的，等查到申请号再写
  const comparisons = new Map(differencesOf(library, family).filter((c) => c.quotes.length).map((c) => [c.term.id, c]));
  return { library, family, domain, doc, ctx, comparisons, basis: basisOf(doc, comparisons, citedElsewhere(library, family, doc?.id)) };
}
const passage = (text: string): Passage => ({ no: 1, heading: null, firstLine: null, text });
const fileOf = ({ domain, family }: Source) => `${domain === COMMON ? COMMON : `domains/${domain}`}/records/knowledge/${family.record.family_id}-extracted.yaml`;

/** 登记过的家族，来源与上次提炼时不同的重新排上队。正在抓取或拆解的，做完再看 */
export async function enqueueChanged(db: Db, root: string): Promise<void> {
  const rows = (await listExtractions(db)).filter((r) => r.tried);
  if (!rows.length) return;
  const library = readGood(root);
  const busy = new Set(await familiesInProgress(db));
  const changed = rows.filter((r) => {
    const source = readSource(library, r.familyId, r.docId);
    return source && source.basis !== r.tried && !busy.has(r.familyId);
  });
  await enqueueExtraction(db, changed.map((r) => r.familyId));
}

/** 返回需要在任务上注明的事，没有时为 undefined */
export async function extractKnowledge(options: ExtractOptions, familyId: string): Promise<string | undefined> {
  const { db, root, log } = options;
  for (let n = 0; n < RESTARTS; n++) {
    let state = await getExtraction(db, familyId);
    const source = readSource(readLibrary(root), familyId, state.docId);
    if (!source) throw new UserError(`${familyId} 已经不在库里`);
    // 先记下，做不成的不会自动一再重来
    // 说明书暂时没有的，仍记着原来用的那一件
    state = { ...state, docId: source.doc?.id ?? state.docId };
    await updateExtraction(db, familyId, { docId: state.docId, tried: source.basis });
    if (await extractOnce(options, source, state)) {
      const { gaps } = await getExtraction(db, familyId);
      return gaps.length ? `说明书有 ${gaps.length} 段没有提炼：${[...new Set(gaps.map((g) => g.problem))].join('；')}` : undefined;
    }
    log('warn', '提炼期间来源又有更新，重新核对');
  }
  throw new UserError('提炼期间来源一直在更新，请稍后重试');
}

/** 来源在此期间变了的返回 false */
async function extractOnce(options: ExtractOptions, source: Source, state: Extraction): Promise<boolean> {
  const { db, enter, log } = options;
  const familyId = source.family.record.family_id;
  enter('knowledge');
  const todo = await refresh(options, source);
  const chunks = chunksOf(source, state);
  const rows = await listExtracted(db, familyId);
  const redo = rows.filter((r) => todo.redraft.has(r.id));
  const drafts = [...source.comparisons.values()].filter((c) => redo.some((r) => r.term === c.term.id) || (!rows.some((r) => r.term === c.term.id) && !state.compared[c.term.id]));
  const waiting = rows.some((r) => !r.settled && !r.reason && !isAside(r, todo));
  if (!source.doc) log('warn', '没有可用的说明书，只比对各国要件');
  if (chunks.length || drafts.length || waiting) {
    // 要用的模型都设置好才开始，免得花了钱才停下
    const { ask, of } = await modelsFor(options, ['knowledge', 'knowledge_review']);
    if (chunks.length) await split(options, source, state, chunks, ask);
    enter('compare');
    if (drafts.length) await compare(options, source, state, drafts, redo, ask);
    enter('review');
    await review(options, source, todo, ask, isSameModel(of('knowledge'), of('knowledge_review')));
    await compareWithOthers(options, source, todo, ask);
  } else log('ok', '来源没有新的内容');
  enter('publish');
  return publish(options, source, todo);
}

interface Todo {
  /** 还没有发布，来源里现在没有了：先收起，来源恢复后接着用 */
  removed: number[];
  /** 补充进别的条目的出处，原文已经没有的 */
  detached: number[];
  /** 记录所依据的来源恢复了原样，不用再处理 */
  restored: Settled['restored'];
  /** 没有写成的规避参考，比对结果变了，重新写 */
  redraft: Set<number>;
}
/** 这次不用再改、再复核的 */
const isAside = (row: Extracted, { removed, restored }: Todo) => row.absent || removed.includes(row.id) || restored.some((r) => r.id === row.id);
const isIn = (text: string | undefined, quote: string) => stripBlank(text ?? '').includes(stripBlank(quote));
const patentOf = (source: string) => source.split('#')[0]!;
/**
 * 以前的结论对照现在的来源。所引的部分没有变的不动；变了的，说明书的重新修改，规避参考由程序换上新的比对结果再复核。
 * 来源没有了的先收起，恢复原样的接着用，都不问模型；同一版来源只处理一次
 */
async function refresh({ db, log }: ExtractOptions, source: Source): Promise<Todo> {
  const { library, doc, ctx, comparisons, family } = source;
  const todo: Todo = { removed: [], detached: [], restored: [], redraft: new Set() };
  const reopened: Parameters<typeof reopenExtracted>[1] = [];
  const revived: number[] = [];
  const rows = await listExtracted(db, family.record.family_id);
  for (const row of rows) {
    const current = row.published ? library.knowledge.find((k) => k.record.record_id === row.published)?.record : undefined;
    // 人决定不收录的，和从记录里删掉的，都不再出现
    if (row.settled && !current && (row.dropped || row.published)) continue;
    const comparison = row.term === null ? undefined : comparisons.get(row.term);
    const basis = (row.term === null ? doc?.hash : comparison?.hash) ?? GONE;
    const lost = basis === GONE || (row.term === null && row.quotes.some((q) => q.page && !isIn(doc!.text, q.text)));
    if (row.sameAs) {
      // 人决定保持原样的，不再提起；没有给它补充过出处的，不用告诉人
      if (row.term !== null || row.dropped) continue;
      if (lost) (row.added ? todo.detached : todo.removed).push(row.id);
      else if (row.open) todo.restored.push({ id: row.id, basis: row.basis, record: row.record, quotes: row.quotes });
      continue;
    }
    if (row.absent) {
      if (lost) continue;
      if (row.term === null || row.basis === basis || row.reason) revived.push(row.id);
      if (row.term === null) continue;
    }
    if (!current) {
      if (lost) todo.removed.push(row.id);
      else if (row.basis === basis) continue;
      else if (comparison) {
        if (row.reason) todo.redraft.add(row.id);
        else reopened.push({ id: row.id, basis, objection: null, reason: null, record: aroundRecord(comparison, row.record.statement), quotes: aroundQuotes(comparison) });
      } else if (row.reason && row.quotes.some((q) => !q.page)) {
        // 以前对不上的引文，在新的原文里对得上了
        const again = auditConclusion(reclaim({ ...row, quotes: row.quotes.map((q) => ({ ...q, page: 1 })) }), ctx!);
        if (!again.final.length && !again.problems.length) reopened.push({ id: row.id, basis, objection: null, reason: null, record: again.record, quotes: again.quotes });
      }
      continue;
    }
    // 以记录里现在的引文为准：这里存的可能已经改过，却没有写进记录
    const own = comparison ? aroundQuotes(comparison) : ownQuotes(current, family, rows);
    const holds = row.term === null ? own.length > 0 && (current.source_quotes ?? []).filter((q) => own.some((o) => o.text === q.text)).every((q) => isIn(sourceText(library, q.source), q.text)) : comparison !== undefined && current.source_basis?.comparison?.hash === basis;
    if (holds && (row.open || row.dropped || !row.settled)) {
      todo.restored.push({ id: row.id, basis, record: draftOf(current), quotes: own });
      continue;
    }
    // 人改以同族另一国为准的，看那一国的原文还在不在
    const elsewhere = row.term === null && doc !== undefined && (current.source_quotes ?? []).some((q) => isOwn(q.source, family) && patentOf(q.source) !== doc.id);
    if (elsewhere && !row.open && !row.dropped && sourceState(library, current)?.changed) {
      reopened.push({ id: row.id, basis, objection: null, reason: '来源已变：所引的原文在现在的说明书里找不到，请按现在的原文修改', record: draftOf(current), quotes: own });
      continue;
    }
    if (row.basis === basis) continue;
    // 人改过来源、已经不由程序跟踪的
    if (row.settled && !row.open && !sourceState(library, current)?.changed) continue;
    if (comparison) {
      reopened.push({ id: row.id, basis, objection: null, reason: null, record: aroundRecord(comparison, row.record.statement), quotes: aroundQuotes(comparison) });
      continue;
    }
    // 人决定保持原样的，不再提起
    if (row.term === null && row.dropped) continue;
    const quotes = own.length ? own : row.quotes;
    if (basis === GONE) {
      reopened.push({ id: row.id, basis, objection: null, reason: row.term === null ? '来源已变：没有可用的说明书，不能重新提炼' : '来源已变：现在没有一条独立权利要求明确要求这个要件，不再支持这条结论', record: draftOf(current), quotes });
    } else if (lost || !row.settled || row.open || row.quotes.some((q) => !q.page)) {
      reopened.push({ id: row.id, basis, objection: '来源已更新，引文在现在的说明书里找不到；请按现在的原文修改，原文已经没有这个内容的不要编', reason: null, record: draftOf(current), quotes });
    }
  }
  if (revived.length) await reviveExtracted(db, revived);
  if (reopened.length) {
    await reopenExtracted(db, reopened);
    log('warn', `${reopened.length} 条结论的来源已变，重新核对`);
  }
  const back = revived.length + todo.restored.length;
  if (back) log('ok', `${back} 条结论的来源已恢复，接着用原来的结果`);
  return todo;
}
/** 记录里由这个家族的说明书提炼、不是另外补充的引文 */
function ownQuotes(record: KnowledgeRecord, family: Family, rows: Extracted[]): Extracted['quotes'] {
  return (record.source_quotes ?? []).filter((q) => isOwn(q.source, family) && !rows.some((r) => r.sameAs === record.record_id && r.added?.quotes.some((x) => sameQuote(x, q))))
    .map(({ text, measure }) => ({ page: 1, where: 'description', text, ...(measure ? { measure } : {}) }));
}
const isOwn = (source: string, family: Family) => source.endsWith('#description') && family.record.members.includes(patentOf(source));
const sameQuote = (a: SourceQuote, b: SourceQuote) => a.source === b.source && a.text === b.text && Boolean(a.measure) === Boolean(b.measure);

/** 没有提炼过的句子，连着的合成一段 */
function chunksOf({ doc }: Source, state: Extraction): Sentence[][] {
  if (!doc) return [];
  const known = new Set([...state.done, ...state.gaps.flatMap((g) => g.sentences)]);
  const chunks: Sentence[][] = [];
  let size = 0;
  for (const s of sentencesOf(doc.text)) {
    if (!s.text.trim() || known.has(s.hash)) continue;
    const last = chunks.at(-1)?.at(-1);
    if (last && last.at + last.text.length === s.at && size + s.text.length <= CHUNK) {
      chunks.at(-1)!.push(s);
      size += s.text.length;
    } else {
      chunks.push([s]);
      size = s.text.length;
    }
  }
  return chunks;
}
const lengthOf = (chunk: Sentence[]) => chunk.reduce((n, s) => n + s.text.length, 0);
const halves = <T>(list: T[]) => [list.slice(0, Math.ceil(list.length / 2)), list.slice(Math.ceil(list.length / 2))];
const nameOf = (chunk: Sentence[]) => `说明书第 ${chunk[0]!.at + 1}–${chunk[0]!.at + lengthOf(chunk)} 字`;

async function split({ db, log, progress }: ExtractOptions, { doc, ctx, family, comparisons }: Source, state: Extraction, chunks: Sentence[][], ask: Ask): Promise<void> {
  const familyId = family.record.family_id;
  const { text, hash } = doc!;
  const { tries, gaps } = state;
  const { left, failure } = await eachOf(chunks, {
    run: async (chunk) => {
      const [from, to] = [chunk[0]!.at, chunk[0]!.at + lengthOf(chunk)];
      const [before, after] = [text.slice(Math.max(0, from - CONTEXT), from), text.slice(to, to + CONTEXT)];
      const { conclusions, repeated } = await splitBatch(ask, {
        pages: [passage(text.slice(from, to))], divisible: canHalve(chunk), ...(before ? { before: passage(before) } : {}), ...(after ? { after: passage(after) } : {}),
      }, ctx!, (message) => log('ok', message));
      const rows = conclusions.map((c): NewExtracted => ({ ...toRow(c, c.attempts, from), term: null, basis: hash }));
      await saveExtracted(db, familyId, rows, { done: chunk.map((s) => s.hash) });
      await progress();
      const held = rows.filter((r) => r.reason).length;
      log(held ? 'warn' : 'ok', `${nameOf(chunk)}：${rows.length} 条结论${held ? `，其中 ${held} 条没有通过检查，发布时进入待处理` : ''}${repeated ? `；另有 ${repeated} 条重复，没有计入` : ''}`);
    },
    halve: (chunk) => (canHalve(chunk) ? halves(chunk) : undefined),
    tries: (chunk) => tries[chunk[0]!.hash] ?? 0,
    countTry: (all) => {
      for (const [first] of all) tries[first!.hash] = (tries[first!.hash] ?? 0) + 1;
      return updateExtraction(db, familyId, { tries });
    },
    giveUp: (chunk, why) => {
      gaps.push({ sentences: chunk.map((s) => s.hash), text: chunk.map((s) => s.text).join('').slice(0, 200), problem: why });
      return updateExtraction(db, familyId, { gaps });
    },
    worked: state.done.length > 0,
    usable: (worked) => worked || comparisons.size > 0,
    warn: (chunk, message) => log('warn', `${nameOf(chunk)}：${message}`),
  });
  if (left.length) throw new UserError(`说明书有 ${left.length} 段没有提炼完：${failure}`);
}
const canHalve = (chunk: Sentence[]) => chunk.length > 1 && lengthOf(chunk) > SMALLEST;
function toRow(...args: Parameters<typeof toStore>) {
  const { pageNo: _p, ...row } = toStore(...args);
  return row;
}

async function compare({ db, log, progress }: ExtractOptions, { family }: Source, state: Extraction, drafts: Comparison[], redo: Extracted[], ask: Ask): Promise<void> {
  const familyId = family.record.family_id;
  const { tries } = state;
  const key = (c: Comparison) => `term:${c.term.id}`;
  /** 重新写的，沿用原来那一条的待处理 */
  const save = async (list: Comparison[], rows: NewExtracted[]) => {
    const old = redo.filter((r) => list.some((c) => c.term.id === r.term));
    const kept = (r: NewExtracted) => ({ ...r, reviewItemId: old.find((o) => o.term === r.term)?.reviewItemId ?? null });
    // 这次说不必写的，原来那一条留着不动
    const replaced = old.filter((o) => rows.some((r) => r.term === o.term)).map((o) => o.id);
    await saveExtracted(db, familyId, rows.map(kept), { compared: Object.fromEntries(list.map((c) => [c.term.id, c.hash])), replaced });
    await progress();
  };
  const groups: Comparison[][] = [];
  for (let i = 0; i < drafts.length; i += TERMS_AT_ONCE) groups.push(drafts.slice(i, i + TERMS_AT_ONCE));
  const { left, failure } = await eachOf(groups, {
    run: async (list) => {
      const drafted = await draftArounds(ask, family.record.title, list, ATTEMPTS, (message) => log('ok', message));
      const rows = drafted.flatMap((d, i): NewExtracted[] => (d === 'skip' ? [] : [{ ...toRow(d, d.attempts, 0), term: list[i]!.term.id, basis: list[i]!.hash }]));
      await save(list, rows);
      const held = rows.filter((r) => r.reason).length;
      const skipped = list.length - rows.length;
      log(held ? 'warn' : 'ok', `比对 ${list.length} 个要件：${rows.length} 条规避参考${skipped ? `，${skipped} 个是产品的基本组成，没有写` : ''}${held ? `；${held} 条没有通过检查，发布时进入待处理` : ''}`);
    },
    halve: (list) => (list.length > 1 ? halves(list) : undefined),
    tries: (list) => Math.max(...list.map((c) => tries[key(c)] ?? 0)),
    countTry: (all) => {
      for (const c of all.flat()) tries[key(c)] = (tries[key(c)] ?? 0) + 1;
      return updateExtraction(db, familyId, { tries });
    },
    giveUp: (list, why) => save(list, list.map((c) => ({ term: c.term.id, basis: c.hash, batch: 0, record: aroundRecord(c, ''), quotes: aroundQuotes(c), language: null, reason: `没有写成：${why}`, attempts: ATTEMPTS, objection: null }))),
    worked: Object.keys(state.compared).length > 0,
    usable: () => true,
    warn: (list, message) => log('warn', `${list.map((c) => c.term.name).join('、')}：${message}`),
  });
  if (left.length) throw new UserError(`${left.flat().length} 个要件没有写成规避参考：${failure}`);
}

/** 几条结论和引文附近的原文；规避参考不需要原文 */
interface Group { rows: Extracted[]; spans: [number, number][] }
/** 引文附近的原文。引文已经找不到的，取用字最接近的一段 */
function spansOf({ quotes, batch }: Extracted, text: string, sentences: Sentence[]): [number, number][] {
  const places = quotes.flatMap((q) => { const spot = locate(text, q.text); return spot ? [[spot.at, spot.at + spot.text.length] as const] : []; });
  if (!places.length) {
    const old = pairsOf(quotes.map((q) => q.text).join(''));
    const alike = (s: Sentence) => { const own = pairsOf(s.text); return own.size ? [...own].filter((x) => old.has(x)).length / Math.sqrt(own.size) : 0; };
    const best = sentences.map((s) => ({ s, n: alike(s) })).sort((a, b) => b.n - a.n)[0];
    const at = best?.n ? best.s.at : Math.min(batch, text.length);
    places.push([at, at]);
  }
  return places.map(([from, to]) => {
    const start = sentences.findLast((s) => s.at <= Math.max(0, from - AROUND_QUOTE))?.at ?? 0;
    const last = sentences.find((s) => s.at + s.text.length >= Math.min(text.length, to + AROUND_QUOTE)) ?? sentences.at(-1)!;
    return [start, last.at + last.text.length];
  });
}
function groupsOf(rows: Extracted[], text: string): Group[] {
  const groups: Group[] = [];
  const sentences = sentencesOf(text);
  const placed = rows.map((row) => ({ row, spans: row.term === null ? joined(spansOf(row, text, sentences)) : [] })).sort((a, b) => Number(a.row.term !== null) - Number(b.row.term !== null) || (a.spans[0]?.[0] ?? 0) - (b.spans[0]?.[0] ?? 0) || a.row.id - b.row.id);
  for (const { row, spans } of placed) {
    const last = groups.at(-1);
    const all = joined([...(last?.spans ?? []), ...spans]);
    if (last && (last.rows[0]!.term === null) === (row.term === null) && row.tries < 2 && last.rows[0]!.tries < 2 && last.rows.length < REVIEW_AT_ONCE && all.reduce((n, [from, to]) => n + to - from, 0) <= CHUNK) {
      last.rows.push(row);
      last.spans = all;
    } else groups.push({ rows: [row], spans });
  }
  return groups;
}

/** 同类里说法最接近的已有设计知识 */
function similar({ library, domain, family }: Source, rows: Extracted[]): Known['list'] {
  const own = new Set(rows.map((r) => r.published));
  const mine = rows.map((r) => pairsOf(r.record.statement));
  // 规避参考说的是一个家族的权利要求，别的家族的说法相同也不是同一条
  const foreign = ({ kind, source_basis, sources }: KnowledgeRecord) => kind === 'design_around' && (source_basis?.comparison ? source_basis.comparison.family_id !== family.record.family_id : !sources.some((s) => family.record.members.includes(patentOf(s))));
  return library.knowledge
    .filter((k) => (k.packageId === domain || k.packageId === COMMON) && rows.some((r) => r.record.kind === k.record.kind) && !own.has(k.record.record_id) && !foreign(k.record))
    .map(({ record: { record_id: id, statement } }) => { const pairs = pairsOf(statement); return { id, statement, score: Math.max(...mine.map((m) => [...m].filter((x) => pairs.has(x)).length / Math.max(1, Math.min(m.size, pairs.size)))) }; })
    .sort((a, b) => b.score - a.score).slice(0, KNOWN_SHOWN).map(({ id, statement }) => ({ id, statement }));
}

async function review({ db, log, progress }: ExtractOptions, source: Source, todo: Todo, ask: Ask, sameModel: boolean): Promise<void> {
  const { family, doc, ctx, comparisons } = source;
  const familyId = family.record.family_id;
  const { title } = family.record;
  const isAround = (g: Group) => g.rows[0]!.term !== null;
  const withTerm = (rows: Extracted[]) => rows.map((r) => ({ comparison: comparisons.get(r.term!)!, statement: r.record.statement }));
  const pagesOf = (g: Group) => g.spans.map(([from, to]) => passage(doc!.text.slice(from, to)));
  /** 第几行与哪一条已有的意思相同 */
  const repeats = new Map<number, string>();
  const listed = async () => (await listExtracted(db, familyId)).filter((r) => !isAside(r, todo));
  await reviewAll<Extracted, Group>({
    list: async () => {
      const rows = await listed();
      // 已经发布的、人处理过的都算数，不能被后来的换掉
      const kept = (r: Extracted) => r.settled || Boolean(r.published) || Boolean(r.reviewItemId);
      const { drop, doubtful } = findRepeats(rows.filter((r) => r.term === null).map((r) => ({ ...r, settled: kept(r), reason: r.dropped ? null : r.reason })));
      if (drop.length) {
        await replaceExtracted(db, rows.filter((r) => drop.includes(r.id)).map((old) => ({ old, next: [] })));
        log('ok', `${drop.length} 条与这个家族已有的相同，没有计入`);
      }
      if (doubtful.size) {
        await saveExtractedReviews(db, [...doubtful].map(([id, reason]) => ({ id, reason })));
        log('warn', `${doubtful.size} 条可能与别的结论重复，发布时进入待处理`);
      }
      return drop.length || doubtful.size ? listed() : rows;
    },
    group: (rows) => groupsOf(rows, doc?.text ?? ''),
    name: (g) => (isAround(g) ? '规避参考' : '说明书'),
    revise: (g) => (isAround(g)
      ? reviseArounds(ask, title, g.rows.map((r) => ({ comparison: comparisons.get(r.term!)!, statement: r.record.statement, problem: r.objection! })))
      : reviseConclusions(ask, { pages: pagesOf(g) }, ctx!, g.rows.map((r) => ({ ...r, problem: r.objection! })))),
    judge: async (g) => {
      const known: Known = { list: similar(source, g.rows), repeats: new Map() };
      const said = isAround(g) ? await judgeArounds(ask, title, withTerm(g.rows), known) : await reviewConclusions(ask, pagesOf(g), ctx!, g.rows, known);
      g.rows.forEach((r, i) => { const same = known.repeats.get(i); if (same && !r.published) repeats.set(r.id, same); });
      return said;
    },
    replace: (changes) => replaceExtracted(db, changes),
    // 意思相同是模型说的，合不合并由人决定
    save: (changes) => saveExtractedReviews(db, changes.map((c) => { const same = c.reviewed ? repeats.get(c.id) : undefined; return { ...c, ...(same ? { reason: sameReason(source.library, same) } : {}), /** 接下来与同族原文对照，失败次数另算 */ ...(c.reviewed ? { tries: 0 } : {}) }; })),
    countTry: (rows) => countExtractedTries(db, rows.map((r) => r.id)),
    log, progress, sameModel,
  });
}
/** 通过复核的，再与同族其他国家的说明书对照。不一致的由人决定以哪一国为准，不让模型改；没有写到的照常发布，记进日志 */
async function compareWithOthers({ db, log, progress }: ExtractOptions, { family, doc }: Source, todo: Todo, ask: Ask): Promise<void> {
  const familyId = family.record.family_id;
  const rows = (await listExtracted(db, familyId)).filter((r) => r.term === null && r.reviewed && !r.reason && !r.settled && !r.versions && !isAside(r, todo));
  if (!rows.length || !doc) return;
  const own = family.patents.find((p) => p.record.doc_id === doc.id)!;
  const versions = versionsOf(family, own);
  const unread = [...new Set(family.patents.map((p) => p.record.country))].filter((c) => c !== own.record.country && !versions.some((v) => v.country === c)
    && !family.patents.some((p) => p.record.country === c && p.text.description && p.record.patent_right_type !== 'design'));
  if (unread.length) log('warn', `${unread.map(countryName).join('、')}没有说明书原文，没有对照`);
  const partial = versions.filter((v) => v.incomplete);
  if (partial.length) log('warn', `${partial.map((v) => countryName(v.country)).join('、')}的说明书没有取全，缺的部分没有对照`);
  if (!versions.length) {
    await saveExtractedReviews(db, rows.map(({ id }) => ({ id, versions: [] })));
    return;
  }
  const at = (r: Extracted) => locate(doc.text, r.quotes[0]?.text ?? '')?.at ?? 0;
  const placed = rows.map((r) => ({ r, at: at(r) })).sort((a, b) => a.at - b.at || a.r.id - b.r.id).map((x) => x.r);
  const groups: Extracted[][] = [];
  const size = Math.max(1, Math.min(COMPARE_AT_ONCE, Math.floor(PAIRS_AT_ONCE / versions.length)));
  for (let i = 0; i < placed.length; i += size) groups.push(placed.slice(i, i + size));
  let [agreed, absent] = [0, 0];
  const { left, failure } = await eachOf(groups, {
    run: async (group) => {
      const results = await compareVersions(ask, family.record.title, { country: own.record.country, text: doc.text }, versions, group.map((r) => ({ statement: r.record.statement, conditions: r.record.conditions ?? '', measure: r.record.required_measure, quotes: r.quotes.map((q) => q.text) })));
      const saved = group.map((r, i) => {
        const { versions: found } = results[i]!;
        return { r, found, reason: differenceOf(results[i]!) };
      });
      await saveExtractedReviews(db, saved.map(({ r, found, reason }) => ({ id: r.id, versions: found, ...(reason ? { reason } : {}) })));
      await progress();
      const passed = saved.filter((s) => !s.reason);
      agreed += passed.filter((s) => s.found.some((v) => v.result === 'same')).length;
      absent += passed.filter((s) => s.found.every((v) => v.result === 'absent')).length;
      const wrong = saved.filter((s) => s.reason);
      if (wrong.length) log('warn', `对照同族原文：${wrong.length} 条没有通过，发布时进入待处理。${wrong.map((s) => `${s.r.record.statement.slice(0, 40)}：${s.found.flatMap((v) => (v.result === 'different' ? [v.problem!] : [])).join('；') || s.reason}`).join('\n')}`);
    },
    halve: (group) => (group.length > 1 ? halves(group) : undefined),
    tries: (group) => Math.max(...group.map((r) => r.tries)),
    countTry: (all) => countExtractedTries(db, all.flat().map((r) => r.id)),
    giveUp: (group, why) => saveExtractedReviews(db, group.map((r) => ({ id: r.id, reason: `没有与同族其他国家的原文对照：${why}` }))),
    worked: false,
    usable: (worked) => worked || rows.some((r) => r.tries),
    warn: (_, message) => log('warn', `对照同族原文：${message}`),
  });
  if (left.length) throw new UserError(`${left.flat().length} 条结论没有与同族原文对照完：${failure}`);
  if (agreed) log('ok', `${agreed} 条与${versions.map((v) => countryName(v.country)).join('、')}的原文对照过，没有不一致`);
  if (absent) log('warn', `${absent} 条在其他国家的原文里没有找到对应的内容，没有可以对照的`);
}
const sameReason = (library: Library, id: string) => {
  const twin = library.knowledge.find((k) => k.record.record_id === id)?.record;
  return `复核认为与 ${id} 意思相同，没有自动合并：${twin?.statement ?? ''}`;
};

/** 失效模式的严重度由审定时填，不算改过内容。校验值与各栏的先后有关，先按记录的格式排好 */
const plainHash = (library: Library, record: KnowledgeRecord) => knowledgeHash(library, KnowledgeRecord.parse(record.kind === 'failure_mode' ? { ...record, severity: null } : record));

/** 要写进 recordId 的一条；没有 wrote 的只记下结果，不改记录。draft 是退下来时放进待处理的内容 */
type Write = { row: Extracted; draft: Extracted; recordId: string; wrote?: true; sameAs?: string; added?: Extracted['added'] };
/** 占着抓取锁重新读取记录、再核对一遍，然后一起写入、发布，把不合格的放进待处理。来源已经变了的不写，返回 false */
async function publish({ db, root, log, alive, waitMs = 60_000 }: ExtractOptions, used: Source, todo: Todo): Promise<boolean> {
  const familyId = used.family.record.family_id;
  return withRecords({ db, root }, async (locked) => {
    alive();
    const library = readGood(root);
    const source = readSource(library, familyId, used.doc?.id ?? null);
    if (!source) throw new UserError(`${familyId} 已经不在库里`);
    if (source.basis !== used.basis) return false;
    const { domain, comparisons, doc, ctx, family } = source;
    const all = await listExtracted(db, familyId);
    // 先更新已经发布的，新的才知道与哪一条相同
    const rows = all.filter((r) => !r.settled && !isAside(r, todo)).sort((a, b) => Number(!a.published) - Number(!b.published) || a.id - b.id);
    const detached = all.filter((r) => todo.detached.includes(r.id));
    if (!rows.length && !detached.length && !todo.removed.length && !todo.restored.length) return true;
    const where = fileOf(source);
    const taken = await reservedRecordIds(db);
    const pending = new Set((await pendingChanges(db)).map((c) => c.target));
    const inReview = new Set(await recordsInReview(db));
    const units = metricUnits(library);
    const entryOf = (id: string) => library.knowledge.find((k) => k.record.record_id === id);
    const hash = (record: KnowledgeRecord) => plainHash(library, record);
    /** 这次改写的，每条只写一次；几处改动都接着上一处改 */
    const works = new Map<string, { where: string; record: KnowledgeRecord }>();
    const nowOf = (id: string) => works.get(id)?.record ?? entryOf(id)?.record;

    const held = new Map<number, { row: Extracted; reason: string; recordId?: string }>();
    const chosen: Write[] = [];
    for (const row of detached) {
      const id = row.sameAs!;
      const entry = entryOf(id)!;
      const { quotes } = row.added!;
      // 人已经去掉了这处引文
      if (!entry.record.source_quotes?.some((q) => quotes.some((x) => sameQuote(x, q)))) {
        todo.removed.push(row.id);
        continue;
      }
      const left = removeSource(nowOf(id)!, row.added!, doc);
      const draft = { ...row, record: draftOf(left ?? entry.record) };
      // 以已有的那条现在的内容为准，只去掉失效的引文
      if (!left || row.writtenHash !== hash(entry.record) || entry.record.reviewed_by || pending.has(id)) {
        held.set(row.id, { row: draft, reason: `来源已变：为 ${id} 补充的引文在现在的说明书里找不到，请核对它的来源` });
        continue;
      }
      works.set(id, { where: entry.where, record: left });
      chosen.push({ row, draft, recordId: id, wrote: true, sameAs: id });
    }
    for (const row of rows) {
      const comparison = row.term === null ? undefined : comparisons.get(row.term);
      const again = row.reason || row.term !== null || !ctx ? undefined : auditConclusion(reclaim(row), ctx);
      const problems = again ? [...again.final, ...again.problems] : comparison ? checkAround(comparison, row.record.statement) : ['来源已经没有了'];
      let reason = row.reason ?? (problems.join('；') || (!row.reviewed ? '没有复核' : row.term === null && !row.versions ? '没有与同族其他国家的原文对照' : ''));
      const content = again ? withQuotes(again.record, row, doc!) : comparison ? withComparison(comparison, row.record.statement, familyId)
        // 没有通过的也带上能对上的引文，由人改好收录后仍点得到原文、随来源更新
        : row.term === null && doc ? withQuotes(row.record, { quotes: row.quotes.filter((q) => isIn(doc.text, q.text)) }, doc) : row.record;
      // 规避参考以家族和用语认：采集库重建过的，记录里可能已经有这一条
      const known = row.published ?? (comparison && library.knowledge.find((k) => k.record.source_basis?.comparison?.family_id === familyId && k.record.source_basis.comparison.term === row.term)?.record.record_id);
      const entry = known ? entryOf(known) : undefined;
      if (entry && !row.published && !reason && entry.record.source_basis!.comparison!.hash === comparison!.hash) {
        log('ok', `与 ${known} 相同，没有重复收录，也没有改动它`);
        chosen.push({ row, draft: row, recordId: known! });
        continue;
      }
      const base = entry && nowOf(known!)!;
      const { others, record: full } = base ? merge(content, base, row, family, detachedFrom(all, detached), doc) : { others: false, record: content };
      const hold = (why: string) => held.set(row.id, { row: { ...row, record: full }, reason: why, ...(entry ? { recordId: known! } : {}) });
      const { metric, unit } = content;
      const usedUnit = metric ? units.get(metric) : undefined;
      if (!reason && usedUnit && usedUnit !== unit) reason = `指标“${metric}”在库里用 ${usedUnit}，这一条用 ${unit}，同一指标只用一种单位`;
      if (!reason && entry && (row.writtenHash !== hash(entry.record) || pending.has(known!))) reason = `来源已变，${known} 有人改过或有待发布的改动，没有自动更新`;
      if (!reason && base && others && keyOf({ record: full }) !== keyOf({ record: base })) reason = `来源已变，${known} 的说法有变化，另有别的来源支持原来的说法，没有自动更新`;
      if (reason) {
        hold(reason);
        continue;
      }
      const recordId = known ?? nextRecordId(library, taken);
      const record = toRecord(recordId, full);
      if ('problem' in record) {
        hold(record.problem);
        continue;
      }
      const draft = { ...row, record: full };
      if (entry) {
        // 内容没有变的保留核对和审定，只换上新的校验值
        const same = hash(record) === hash(base!);
        if (!same && base!.reviewed_by) log('warn', `${recordId} 的内容随来源更新，原来的核对作废，须重新核对`);
        works.set(recordId, { where: entry.where, record: same ? { ...base!, source_basis: record.source_basis } : record });
        chosen.push({ row, draft, recordId, wrote: true });
        continue;
      }
      // 从记录里删掉的不再写回去
      if (row.published) {
        chosen.push({ row, draft, recordId });
        continue;
      }
      const twin = comparison ? undefined : library.knowledge.find((k) => (k.packageId === domain || k.packageId === COMMON) && keyOf({ record: nowOf(k.record.record_id)! }) === keyOf({ record }));
      if (twin) {
        const id = twin.record.record_id;
        // 补充出处会让已有的核对作废，所以核对过的不动；等人决定的也不动，免得保存时又被盖掉
        const free = !twin.record.reviewed_by && !pending.has(id) && !inReview.has(id);
        const { record: merged, added } = free ? addSource(nowOf(id)!, record, detachedFrom(all, detached).filter((r) => r.sameAs === id), doc!) : { record: undefined, added: null };
        if (merged && added) works.set(id, { where: twin.where, record: merged });
        log('ok', `与 ${id} 相同，${added ? '只补充出处' : '没有重复收录，也没有改动它'}`);
        chosen.push({ row, draft, recordId: id, sameAs: id, ...(added ? { wrote: true, added } : {}) });
        continue;
      }
      taken.push(recordId);
      if (metric && unit) units.set(metric, unit);
      works.set(recordId, { where, record });
      chosen.push({ row, draft, recordId, wrote: true });
    }

    // 记录检查不通过的，只退下那几条
    let changes: Changes;
    for (;;) {
      changes = filesOf(root, [...works].map(([recordId, w]) => ({ ...w, recordId })));
      const errors = changes.size ? tryChanges(root, changes) : [];
      if (!errors.length) break;
      const reasons = reasonsOf(errors, [...works.keys()]);
      if (!reasons.size) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
      for (const c of chosen.filter((x) => x.wrote && reasons.has(x.recordId))) {
        held.set(c.row.id, { row: c.draft, reason: reasons.get(c.recordId)! });
        chosen.splice(chosen.indexOf(c), 1);
      }
      for (const id of reasons.keys()) works.delete(id);
    }

    const settled: Settled = {
      published: chosen.filter((c) => !detached.includes(c.row)).map(({ row, recordId, wrote, sameAs, added }) => ({ id: row.id, recordId, writtenHash: wrote ? hash(works.get(recordId)!.record) : null, ...(sameAs ? { sameAs, added } : {}) })),
      held: [...held.values()].map(({ row, reason, recordId }) => {
        const replaces = recordId ?? (row.published && entryOf(row.published) ? row.published : undefined);
        const draft = toDraft(domain, { ...row, quotes: row.quotes.map((q) => ({ ...q, where: q.where === 'description' ? '说明书' : q.where })) });
        const versions = row.versions?.some((v) => v.result === 'different') ? { versions: { source: `${doc!.id}#description`, others: row.versions } } : {};
        return { id: row.id, reason, draft: { ...draft, ...versions, ...(replaces ? { replaces, seen: seenOf(library, nowOf(replaces)!) } : {}) }, ...(recordId ? { recordId } : {}) };
      }),
      restored: todo.restored,
      absent: [...todo.removed, ...chosen.filter((c) => detached.includes(c.row)).map((c) => c.row.id)],
      rewritten: [...works].flatMap(([recordId, { record }]) => { const before = entryOf(recordId)?.record; return before ? [{ recordId, from: hash(before), to: hash(record) }] : []; }),
      withdrawn: [...works].flatMap(([recordId, { record }]) => {
        const before = entryOf(recordId)?.record;
        if (!before || !isTrimmed(record, before)) return [];
        const gone = (before.source_quotes ?? []).filter((q) => !record.source_quotes?.some((x) => sameQuote(x, q)));
        return [{ recordId, from: seenOf(library, before), to: seenOf(library, record), sources: before.sources.filter((s) => !record.sources.includes(s)), quotes: gone }];
      }),
    };
    let stale: string[] = [];
    await commitRecords({ db, root, alive: () => { alive(); locked(); } }, changes, {
      settle: (tx) => finishExtraction(tx, familyId, settled),
      words: { action: '提炼', untouched: '记录没有改动', still: '，结论都已存下，重试时直接发布' },
      onPublished: (titles) => { stale = titles; },
    });
    log('ok', works.size ? `已发布 ${works.size} 条设计知识` : '没有要发布的设计知识');
    if (held.size) log('warn', `${held.size} 条没有通过检查，已进入待处理`);
    if (stale.length) log('warn', staleNote(stale));
    return true;
  }, waitMs);
}
/** 这个家族还补充在别的条目里的出处，不含这次撤回的 */
const detachedFrom = (all: Extracted[], detached: Extracted[]) => all.filter((r) => r.added && !detached.includes(r));

type Content = ConclusionDraft['record'];
/** 已有的一条放进待处理时的样子 */
function draftOf(record: KnowledgeRecord): Content {
  const { record_id: _id, severity: _s, reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, ...content } = record;
  return content;
}
const withQuotes = (record: Content, { quotes }: Pick<Extracted, 'quotes'>, doc: NonNullable<Source['doc']>): Content => {
  const source = `${doc.id}#description`;
  const found = quotes.filter((q) => q.page);
  return { ...record, ...(found.length ? { source_quotes: found.map(({ text, measure }) => ({ source, text, ...(measure ? { measure } : {}) })), source_basis: { texts: { [source]: doc.hash } } } : {}) };
};
const withComparison = (c: Comparison, statement: string, familyId: string): Content => ({ ...aroundRecord(c, statement), source_quotes: c.quotes, source_basis: { comparison: { family_id: familyId, term: c.term.id, hash: c.hash } } });

type Doc = NonNullable<Source['doc']>;
/** 引用说明书的校验值：引文都对得上现在的原文才换成新的，否则留着原来的，仍显示来源已变 */
function basisFor(quotes: SourceQuote[], old: KnowledgeRecord['source_basis'], doc: Doc | undefined): Pick<KnowledgeRecord, 'source_basis'> {
  const texts: Record<string, string> = {};
  for (const source of new Set(quotes.map((q) => q.source).filter((s) => s.endsWith('#description')))) {
    const current = doc && source === `${doc.id}#description` && quotes.every((q) => q.source !== source || isIn(doc.text, q.text)) ? doc.hash : undefined;
    const hash = current ?? old?.texts?.[source];
    if (hash) texts[source] = hash;
  }
  const basis = { ...(Object.keys(texts).length ? { texts } : {}), ...(old?.comparison ? { comparison: old.comparison } : {}) };
  return Object.keys(basis).length ? { source_basis: basis } : {};
}
/** 更新一条时留住别人写的：人写的来源，以及另外补充的来源和引文。others 表示有这样的 */
function merge(content: Content, base: KnowledgeRecord, row: Extracted, family: Family, added: Extracted[], doc: Doc | undefined): { others: boolean; record: Content } {
  const extra = added.filter((r) => r.sameAs === base.record_id).flatMap((r) => r.added!.quotes);
  const mine = (source: string) => (row.term === null ? isOwn(source, family) : family.record.members.includes(patentOf(source)));
  const own = content.source_quotes ?? [];
  const quotes = (base.source_quotes ?? []).filter((q) => (!mine(q.source) || extra.some((x) => sameQuote(x, q))) && !own.some((x) => sameQuote(x, q)));
  const listed = content.sources ?? [];
  const sources = base.sources.filter((s) => !listed.includes(s) && (!mine(s) || quotes.some((q) => q.source === s)));
  if (!quotes.length && !sources.length) return { others: false, record: content };
  const { source_quotes: _q, source_basis: basis, ...rest } = content;
  const all = [...own, ...quotes];
  return { others: true, record: { ...rest, sources: [...listed, ...sources], ...(all.length ? { source_quotes: all } : {}), ...basisFor(all, { ...basis, texts: { ...base.source_basis?.texts, ...(row.term === null ? {} : basis?.texts) } }, doc) } };
}
/** 给已有的一条补充出处。added 是这次真正新增的，没有时为 null；before 是以前给它补充的 */
function addSource(to: KnowledgeRecord, from: KnowledgeRecord, before: Extracted[], doc: Doc): { record: KnowledgeRecord; added: Extracted['added'] } {
  const had = to.source_quotes ?? [];
  const quotes = from.source_quotes!.filter((q) => !had.some((x) => sameQuote(x, q)));
  // 以前补充时新增的来源，最后一处引文撤回时才删，所以都记着
  const sources = from.sources.filter((s) => !to.sources.includes(s) || before.some((r) => r.added!.sources.includes(s)));
  if (!quotes.length) return { record: to, added: null };
  const all = [...had, ...quotes];
  return { record: { ...to, sources: [...new Set([...to.sources, ...from.sources])], source_quotes: all, ...basisFor(all, { ...to.source_basis, texts: { ...from.source_basis?.texts, ...to.source_basis?.texts } }, doc) }, added: { sources, quotes } };
}
/** 撤回补充的引文；补充时新增的来源没有别的引文了才删，原来就有的保留。没有别的来源时返回 undefined */
function removeSource(from: KnowledgeRecord, added: NonNullable<Extracted['added']>, doc: Doc | undefined): KnowledgeRecord | undefined {
  const quotes = (from.source_quotes ?? []).filter((q) => !added.quotes.some((x) => sameQuote(x, q)));
  const sources = from.sources.filter((s) => !added.sources.includes(s) || quotes.some((q) => q.source === s));
  if (!sources.length) return undefined;
  const { source_quotes: _q, source_basis: basis, ...rest } = from;
  return { ...rest, sources, ...(quotes.length ? { source_quotes: quotes } : {}), ...basisFor(quotes, basis, doc) };
}

/** 与改写以前相比只去掉了来源或引文，别的都没有变 */
function isTrimmed(now: KnowledgeRecord, before: KnowledgeRecord): boolean {
  const rest = (record: KnowledgeRecord) => { const { sources: _s, source_quotes: _q, source_basis: _b, ...content } = KnowledgeRecord.parse(record); return JSON.stringify(content); };
  const quotes = now.source_quotes ?? [];
  return rest(now) === rest(before) && now.sources.every((s) => before.sources.includes(s)) && quotes.every((q) => before.source_quotes?.some((x) => sameQuote(x, q)))
    && (now.sources.length < before.sources.length || quotes.length < (before.source_quotes?.length ?? 0));
}

/** 换掉已有的，新的加在末尾 */
function filesOf(root: string, edits: KnowledgeEdit[]): Changes {
  const changes: Changes = new Map();
  for (const where of new Set(edits.map((e) => e.where))) {
    const own = edits.filter((e) => e.where === where);
    const path = join(root, where);
    changes.set(where, existsSync(path) ? editKnowledgeFile(readFileSync(path, 'utf8'), own) : stringify({ knowledge: own.map((e) => e.record) }, { lineWidth: 0 }));
  }
  return changes;
}
