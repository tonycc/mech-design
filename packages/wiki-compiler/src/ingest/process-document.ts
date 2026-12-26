// 处理一份论文、标准或手册：提取文字、识别扫描页、拆成单条结论、复核、对应标准用语、发布。
// 每页、每批做完就存进采集库，重试时接着做。锁的先后：占着抓取锁领任务并占住它（jobs.ts），随即让出抓取锁；
// 调用模型时只占着任务，最后用 withRecords 再取抓取锁写入。两把锁都是拿不到就放弃，等也有时限，不会互相等死

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  clearPages, countPageTries, countReviewTries, type Db, disabledIds, type DocumentConclusion, type DocumentPage, documentTermIds, draftTermIds, finishDocument, getUpload, isProcessed, type Job, listConclusions, listEarlier, listPages, ModelAnswerError,
  pendingChanges, recordsAsked, reopenPages, replaceConclusions, rescanPages, reserveConclusionIds, reservedRecordIds, saveConclusionReviews, saveConclusions, saveConclusionTerms, savePage, savePages, type UploadedFile, UserError,
} from '@mech-design/server';
import { type ConclusionDraft, type DocumentKind, isDocumentKind, isSameModel, type JobStep, type KnowledgeFile, type KnowledgeRecord, type LogLevel, type UploadFormat } from '@mech-design/shared';
import { parse, stringify } from 'yaml';
import { commitRecords, withRecords } from '../commit-records.ts';
import { knowledgeHash, validReview } from '../content-hash.ts';
import { type Changes, readGood, tryChanges } from '../family-records.ts';
import { COMMON, type Library, readLibrary } from '../library.ts';
import { staleNote } from '../sync-index.ts';
import { addTerms, dropReplacedTerms } from '../resolve-term.ts';
import { type Ask, termsOf } from '../split-claims.ts';
import { type SplitTools, wordsFor } from '../split-family.ts';
import { eachOf, modelsFor, reviewAll, toStore } from './conclusion-loop.ts';
import { auditConclusion, type AuditContext, type FoundTerm, reclaim, toDraft, toRecord } from './document-audit.ts';
import { judgePage, onlyRepeated, pageNames, readPassages } from './document-pages.ts';
import { addedTo, type Earlier, earlierOf, extractedFrom, knownOf, reasonFor, rowIdOf, settle, twinsIn } from './earlier-conclusions.ts';
import { verifyFileBytes } from './extract-text.ts';
import { editKnowledgeFile, nextRecordId } from './manual-knowledge.ts';
import { PageProblem, type PdfLimits, PdfReader } from './pdf-reader.ts';
import { type Batch, BATCH_PAGES, findRepeats, type Known, matchTerms, recognize, reviewConclusions, reviseConclusions, splitBatch, type SplitContext } from './split-document.ts';

export interface DocumentOptions {
  db: Db;
  root: string;
  split: Pick<SplitTools, 'secret' | 'call'>;
  enter: (step: JobStep) => void;
  log: (level: LogLevel, message: string) => void;
  /** 做成了一部分，之后中断也不算没有进展 */
  progress: () => Promise<unknown>;
  /** 确认还占着这个任务 */
  alive: () => void;
  /** 写入时最多等抓取锁多少毫秒 */
  waitMs?: number;
  /** 读 PDF 的上限，测试时改小 */
  pdf?: PdfLimits | undefined;
}
type File = UploadedFile & { kind: DocumentKind; format: UploadFormat; path: string; refId: string };

/** 一次给模型的字数 */
const BATCH_SIZE = 9000;
const TERMS_AT_ONCE = 20;
/** 一次复核几条 */
const REVIEW_AT_ONCE = 8;

const COMMON_TERMS = `${COMMON}/structure_terms.yaml`;
const knowledgeFile = ({ domainId, refId }: Pick<File, 'domainId' | 'refId'>) => `${domainId === COMMON ? COMMON : `domains/${domainId}`}/records/knowledge/${refId}.yaml`;

/** 返回需要在任务上注明的事，没有时为 undefined */
export async function processDocument(options: DocumentOptions, job: Pick<Job, 'place'>): Promise<string | undefined> {
  const { db, enter, log } = options;
  const uploadId = job.place.uploadId;
  const file = uploadId ? await getUpload(db, uploadId) : null;
  if (!file || !isDocumentKind(file.kind) || !file.path || !file.format || !file.refId) throw new UserError('找不到上传的文件记录');
  const doc = file as File;
  const summary = async () => {
    const pages = await listPages(db, doc.id);
    const of = (state: DocumentPage['state']) => pages.filter((p) => p.state === state);
    const [unclear, failed] = [of('unclear'), of('failed')];
    const notes = [
      ...(failed.length ? [`${pageNames(doc.format, failed.map((p) => p.no))}没有处理：${[...new Set(failed.map((p) => p.problem))].join('；')}`] : []),
      ...(unclear.length ? [`${pageNames(doc.format, unclear.map((p) => p.no))}识别不清，没有从中提炼`] : []),
    ];
    return notes.join('\n') || undefined;
  };
  // 上次写入以后、任务结束以前中断的
  if (doc.processedAt) return summary();

  // 没有出处的写不进记录，不等花了钱才发现
  if (!readLibrary(options.root).references.some((r) => r.record.ref_id === doc.refId)) throw new UserError(`${doc.refId} 的出处已不在记录里，不能处理`);
  enter('extract');
  await extract(options, doc);
  let pages = await listPages(db, doc.id);
  const has = (...states: DocumentPage['state'][]) => pages.some((p) => states.includes(p.state));
  // 上次一页也没有用上的，重试时全部再试
  if (!has('ready', 'to_scan')) {
    await reopenPages(db, doc.id);
    await rescanPages(db, doc.id);
    await extract(options, doc);
    pages = await listPages(db, doc.id);
  }
  // 要用的模型都设置好才开始，免得花了钱才停下
  const scans = has('to_scan');
  enter(scans ? 'scan' : 'conclusions');
  const models = await modelsFor(options, [...(scans ? ['scan' as const] : []), 'conclusions', 'knowledge_review', 'terms']);
  const { ask } = models;
  if (scans) await scan(options, doc, ask);
  pages = await listPages(db, doc.id);
  if (!has('ready')) throw new UserError(has('failed') ? `没有一页处理成功：${pages.find((p) => p.state === 'failed')!.problem}` : has('unclear') ? '没有一页能识别清楚，请核对原件，或换一个能识别图片的模型再重试' : '文件里没有文字');

  enter('conclusions');
  await split(options, doc, pages, ask);
  enter('review');
  await review(options, doc, ask, isSameModel(models.of('conclusions'), models.of('knowledge_review')));
  enter('terms');
  await match(options, doc, ask);
  enter('publish');
  await publish(options, doc);
  return summary();
}

function bytesOf(root: string, { path }: File): Buffer {
  const abs = join(root, path);
  if (!existsSync(abs)) throw new UserError(`找不到已保存的原件：${path}`);
  return readFileSync(abs);
}

/** 逐页读，读一页存一页，重启后接着读 */
async function extract(options: DocumentOptions, file: File): Promise<void> {
  const { db, root, log, progress } = options;
  let pages = await listPages(db, file.id);
  if (pages.length && !pages.some((p) => p.state === 'to_extract')) return;
  const bytes = bytesOf(root, file);
  verifyFileBytes(file.format, bytes);
  const unit = file.format === 'pdf' ? '页' : '段';
  if (file.format !== 'pdf') {
    const { pages: found, images } = readPassages(file.format, bytes);
    if (!found.length) throw new UserError('文件里没有文字');
    await savePages(db, file.id, found);
    await progress();
    log('ok', `共 ${found.length} ${unit}`);
    if (images) log('warn', `有 ${images} 张图片，其中的文字没有识别`);
    return;
  }
  await readPdf(options, file, bytes);
  pages = await listPages(db, file.id);
  // 全都读不出来的不留下，排除原因后重试能从头再来
  if (pages.every((p) => p.state === 'failed' || p.state === 'blank') && pages.some((p) => p.state === 'failed')) {
    await clearPages(db, file.id);
    throw new UserError(`没有一页读得出来：${pages.find((p) => p.state === 'failed')!.problem}`);
  }
  // 各页都一样的声明、水印不算正文。拆过以后不再改
  if (!pages.some((p) => p.split) && !(await listConclusions(db, file.id)).length) for (const no of onlyRepeated(pages.filter((p) => !p.scanned))) await savePage(db, file.id, no, { state: 'to_scan', scanned: true, text: '', pictures: false });
  pages = await listPages(db, file.id);
  const names = (test: (p: DocumentPage) => boolean, say: string) => {
    const found = pages.filter(test).map((p) => p.no);
    return found.length ? `，${pageNames(file.format, found)}${say}` : '';
  };
  log('ok', `共 ${pages.length} ${unit}${names((p) => p.state === 'to_scan', '是扫描页')}${names((p) => p.state === 'blank', '是空白页')}`);
  const pictured = names((p) => p.state === 'ready' && p.pictures, '有图片，其中的文字没有识别').slice(1);
  if (pictured) log('warn', pictured);
}
async function readPdf({ db, log, progress, alive, pdf: limits }: DocumentOptions, file: File, bytes: Buffer): Promise<void> {
  const pdf = new PdfReader(bytes, limits);
  try {
    const count = await pdf.open();
    await savePages(db, file.id, Array.from({ length: count }, (_, i) => ({ no: i + 1, state: 'to_extract', text: '' })));
    for (const { no, state } of await listPages(db, file.id)) {
      if (state !== 'to_extract') continue;
      alive();
      try {
        await savePage(db, file.id, no, judgePage(await pdf.read(no)));
      } catch (e) {
        if (!(e instanceof PageProblem)) throw e;
        await savePage(db, file.id, no, { state: 'failed', problem: `这一页读不出来：${e.message}` });
        log('warn', `${pageNames(file.format, [no])}读不出来：${e.message}`);
      }
      await progress();
    }
  } finally {
    pdf.close();
  }
}

async function scan({ db, root, log, progress, alive, pdf: limits }: DocumentOptions, file: File, ask: Ask): Promise<void> {
  const pages = await listPages(db, file.id);
  const pdf = new PdfReader(bytesOf(root, file), limits);
  const name = (p: DocumentPage) => pageNames(file.format, [p.no]);
  try {
    const { left, failure } = await eachOf(pages.filter((p) => p.state === 'to_scan'), {
      run: async (p) => {
        alive();
        let drawn: Awaited<ReturnType<PdfReader['draw']>>;
        try {
          drawn = await pdf.draw(p.no);
        } catch (e) {
          if (!(e instanceof PageProblem)) throw e;
          await savePage(db, file.id, p.no, { state: 'failed', problem: `这一页画不出来：${e.message}` });
          return log('warn', `${name(p)}画不出来：${e.message}`);
        }
        const { text, problem } = await recognize(ask, Buffer.from(drawn.jpeg));
        await savePage(db, file.id, p.no, problem ? { state: 'unclear', text, problem } : { state: 'ready', text, tries: 0 });
        await progress();
        log(problem ? 'warn' : 'ok', `${name(p)}：${problem ? `识别不清。${problem}` : '已识别'}`);
      },
      halve: () => undefined,
      tries: (p) => p.tries,
      countTry: (all) => countPageTries(db, file.id, all.map((p) => p.no)),
      giveUp: (p, why) => savePage(db, file.id, p.no, { state: 'failed', problem: `没有识别：${why}` }),
      worked: pages.some((p) => p.scanned && (p.state === 'ready' || p.state === 'unclear')),
      usable: async () => (await listPages(db, file.id)).some((p) => p.state === 'ready'),
      warn: (p, message) => log('warn', `${name(p)}：${message}`),
    });
    if (left.length) throw new UserError(`${pageNames(file.format, left.map((p) => p.no))}没有识别：${failure}`);
  } finally {
    pdf.close();
  }
}

/** 部位、故障现象和指标以现在的记录为准 */
function contextOf(library: Library, file: File): Omit<AuditContext, 'pages'> {
  const vocabulary = library.vocabularies.get(file.domainId);
  if (!vocabulary) throw new UserError(`没有品类 ${file.domainId}`);
  return { format: file.format, kind: file.kind, refId: file.refId, domain: file.domainId, slots: vocabulary.componentSlots, symptoms: vocabulary.symptoms };
}
export const metricUnits = (library: Library) => new Map(library.knowledge.flatMap(({ record }) => (record.metric && record.unit ? [[record.metric, record.unit] as [string, string]] : [])));

/** 还没拆的页，连续的几页一批 */
function batchesOf(pages: DocumentPage[]): DocumentPage[][] {
  const batches: DocumentPage[][] = [];
  let size = 0;
  for (const page of pages) {
    if (page.state !== 'ready' || page.split) continue;
    const last = batches.at(-1);
    // 两次都没有做成的单独再试，免得连累前后几页
    if (last && page.tries < 2 && last[0]!.tries < 2 && last.at(-1)!.no === page.no - 1 && last.length < BATCH_PAGES && size + page.text.length <= BATCH_SIZE) {
      last.push(page);
      size += page.text.length;
    } else {
      batches.push([page]);
      size = page.text.length;
    }
  }
  return batches;
}

/** 整份资料里能引用的页，以及核对时要用的清单 */
function splitContext(root: string, file: File, pages: DocumentPage[]): SplitContext {
  const library = readLibrary(root);
  return { ...contextOf(library, file), title: file.title, metrics: metricUnits(library), pages: readyPages(pages) };
}
const readyPages = (pages: DocumentPage[]) => new Map(pages.filter((p) => p.state === 'ready').map((p) => [p.no, p]));
const around = (ready: Map<number, DocumentPage>, own: DocumentPage[]): Batch => ({ pages: own, before: ready.get(own[0]!.no - 1), after: ready.get(own.at(-1)!.no + 1) });

async function split({ db, root, log, progress }: DocumentOptions, file: File, pages: DocumentPage[], ask: Ask): Promise<void> {
  const ctx = splitContext(root, file, pages);
  const ready = readyPages(pages);
  const name = (own: DocumentPage[]) => pageNames(file.format, own.map((p) => p.no));
  const { left, failure } = await eachOf(batchesOf(pages), {
    run: async (own) => {
      const { conclusions, repeated } = await splitBatch(ask, around(ready, own), ctx, (message) => log('ok', message));
      const rows = conclusions.map((c) => toStore(c, c.attempts, own[0]!.no));
      await saveConclusions(db, file.id, own.map((p) => p.no), rows);
      await progress();
      const held = rows.filter((c) => c.reason).length;
      log(held ? 'warn' : 'ok', `${name(own)}：${rows.length} 条结论${held ? `，其中 ${held} 条没有通过检查，发布时进入待处理` : ''}${repeated ? `；另有 ${repeated} 条重复，没有计入` : ''}`);
    },
    halve: (own) => (own.length > 1 ? [own.slice(0, Math.ceil(own.length / 2)), own.slice(Math.ceil(own.length / 2))] : undefined),
    tries: (own) => Math.max(...own.map((p) => p.tries)),
    countTry: (all) => countPageTries(db, file.id, all.flat().map((p) => p.no)),
    giveUp: async (own, why) => { for (const p of own) await savePage(db, file.id, p.no, { state: 'failed', problem: `没有拆成结论：${why}` }); },
    worked: pages.some((p) => p.split),
    usable: (worked) => worked,
    warn: (own, message) => log('warn', `${name(own)}：${message}`),
  });
  if (left.length) throw new UserError(`${pageNames(file.format, left.flat().map((p) => p.no))}没有拆完：${failure}`);
}

/** 以前处理出的结论，和人对它们做过什么 */
async function readEarlier(db: Db, library: Library, file: File, ctx: AuditContext): Promise<Earlier[]> {
  const rows = await listEarlier(db, file.id);
  if (!rows.length) return [];
  const guarded = new Set([...(await pendingChanges(db)).map((c) => c.target), ...(await recordsAsked(db)), ...(await disabledIds(db))]);
  return earlierOf(rows, library, ctx, knowledgeFile(file), guarded);
}

/** 去掉前后两批都给出的 */
async function settleRepeats({ db, log }: DocumentOptions, file: File, earlier: Earlier[]): Promise<void> {
  const rows = (await listConclusions(db, file.id)).filter((r) => !r.settled);
  const twins = twinsIn(earlier, rows);
  const { drop, doubtful } = findRepeats(rows.filter((r) => !twins.has(r)));
  if (drop.length) {
    await replaceConclusions(db, file.id, drop, []);
    log('ok', `${drop.length} 条与前后几页给出的相同，没有计入`);
  }
  if (doubtful.size) {
    await saveConclusionReviews(db, [...doubtful].map(([id, reason]) => ({ id, reason })));
    log('warn', `${doubtful.size} 条可能与别的结论重复，发布时进入待处理`);
  }
}

/** 几条结论和它们引文所在的几页，一起复核或修改；页太多、太长的分开 */
interface Group { rows: DocumentConclusion[]; pages: DocumentPage[] }
function groupsOf(rows: DocumentConclusion[], ready: Map<number, DocumentPage>): Group[] {
  const groups: Group[] = [];
  const quoted = (row: DocumentConclusion) => {
    const own = [...new Set(row.quotes.map((q) => q.page))].flatMap((no) => ready.get(no) ?? []);
    // 引文对不上任何一页的，给出它所在的那一批
    return own.length ? own : [ready.get(row.batch)!];
  };
  for (const row of [...rows].sort((a, b) => (a.pageNo ?? 0) - (b.pageNo ?? 0) || a.id - b.id)) {
    const last = groups.at(-1);
    const own = quoted(row);
    const pages = [...new Set([...(last?.pages ?? []), ...own])].sort((a, b) => a.no - b.no);
    if (last && row.tries < 2 && last.rows[0]!.tries < 2 && last.rows.length < REVIEW_AT_ONCE && pages.length <= BATCH_PAGES && pages.reduce((n, p) => n + p.text.length, 0) <= BATCH_SIZE) {
      last.rows.push(row);
      last.pages = pages;
    } else {
      groups.push({ rows: [row], pages: own.sort((a, b) => a.no - b.no) });
    }
  }
  return groups;
}

async function review(options: DocumentOptions, file: File, ask: Ask, sameModel: boolean): Promise<void> {
  const { db, root, log, progress } = options;
  const pages = await listPages(db, file.id);
  const ctx = splitContext(root, file, pages);
  const ready = readyPages(pages);
  const earlier = await readEarlier(db, readLibrary(root), file, ctx);
  /** 与以前的哪一条意思相同；复核明确说了没有的为 null */
  const repeats = new Map<number, number | null>();
  await reviewAll<DocumentConclusion, Group>({
    list: async () => {
      await settleRepeats(options, file, earlier);
      const rows = (await listConclusions(db, file.id)).filter((r) => !r.settled);
      const twins = twinsIn(earlier, rows);
      return rows.filter((r) => !twins.has(r));
    },
    group: (rows) => groupsOf(rows, ready),
    name: (g) => pageNames(file.format, g.pages.map((p) => p.no)),
    revise: (g) => reviseConclusions(ask, around(ready, g.pages), ctx, g.rows.map((r) => ({ ...r, problem: r.objection! }))),
    judge: async (g) => {
      const known: Known = { list: knownOf(earlier, g.rows), repeats: new Map(), none: new Set() };
      try {
        const said = await reviewConclusions(ask, g.pages, ctx, g.rows, known);
        for (const [i, row] of g.rows.entries()) {
          const before = repeats.get(row.id) ?? row.sameAs;
          // 以前指出过的，这次给它看过那一条、它又明确写了没有，才算没有
          if (said[i] !== undefined && known.none!.has(i) && known.list.some((k) => rowIdOf(k.id) === before)) repeats.set(row.id, null);
        }
        return said;
      } finally {
        // 指出了哪一条就记下，不管有没有说清楚原文支持不支持；调用出错停下的也先存着
        const found = [...known.repeats].map(([i, id]) => ({ id: g.rows[i]!.id, sameAs: rowIdOf(id) }));
        for (const { id, sameAs } of found) repeats.set(id, sameAs);
        await saveConclusionReviews(db, found);
      }
    },
    replace: (changes) => replaceConclusions(db, file.id, changes.map((c) => c.old.id), changes.flatMap((c) => c.next.map((x) => ({ ...x, sameAs: c.old.sameAs })))),
    save: (changes) => saveConclusionReviews(db, changes.map((c) => ({ ...c, ...(repeats.has(c.id) ? { sameAs: repeats.get(c.id)! } : {}) }))),
    countTry: (rows) => countReviewTries(db, rows.map((r) => r.id)),
    log, progress, sameModel,
  });
}

async function match({ db, root, log, progress }: DocumentOptions, file: File, ask: Ask): Promise<void> {
  const all = (await listConclusions(db, file.id)).filter((r) => !r.settled);
  const earlier = await readEarlier(db, readLibrary(root), file, splitContext(root, file, await listPages(db, file.id)));
  const twins = twinsIn(earlier, all);
  // 与以前的相同、不会收录的，不用对应
  const rows = all.filter((r) => !twins.has(r));
  const added = new Map(rows.flatMap((r) => r.terms ?? []).map((t) => [t.id, t]));
  const waiting = rows.filter((r) => !r.reason && !r.terms);
  for (let i = 0; i < waiting.length; i += TERMS_AT_ONCE) {
    const part = waiting.slice(i, i + TERMS_AT_ONCE);
    const words = wordsFor(readLibrary(root), file.domainId, []);
    const known = new Set(words.ids);
    // 前面几批新增的候选还没有写入用语表
    for (const t of added.values()) if (!words.ids.has(t.id)) {
      words.terms.push({ ...t, synonyms: [], includes: [], key: true, candidate: true });
      words.ids.add(t.id);
    }
    let found: FoundTerm[][];
    try {
      found = await matchTerms(ask, part.map((r) => r.record.statement), words);
    } catch (e) {
      // 用语只供查找和归类，不影响结论本身
      if (!(e instanceof ModelAnswerError)) throw e;
      log('warn', `${part.length} 条结论没有对应上标准用语：${e.message}`);
      // 不记成没有用语：换掉旧的一条时，要沿用它的
      continue;
    }
    for (const t of found.flat()) added.set(t.id, t);
    await saveConclusionTerms(db, part.map((r, k) => ({ id: r.id, terms: found[k]! })));
    await progress();
    const used = [...new Map(found.flat().map((t) => [t.id, t])).values()];
    const fresh = used.filter((t) => !known.has(t.id));
    log('ok', `${part.length} 条结论对应到 ${used.length} 个标准用语${fresh.length ? `，候选用语：${fresh.map((t) => t.name).join('、')}` : ''}`);
  }
}

/** 哪几条没有通过记录检查，各是什么原因；与它们无关的错误不在里面 */
export function reasonsOf(errors: { where: string; message: string }[], recordIds: string[]): Map<string, string> {
  return new Map(recordIds.flatMap((id): [string, string][] => {
    const own = errors.filter((e) => new RegExp(`${id}(?!\\d)`).test(`${e.where} ${e.message}`));
    return own.length ? [[id, own.map((e) => e.message).join('；')]] : [];
  }));
}
const listErrors = (errors: { where: string; message: string }[]) => errors.map((e) => `${e.where}  ${e.message}`).join('\n');

/** 占着抓取锁重新读取记录、再核对一遍，然后一起写入、发布，把不合格的放进待处理，并标明已处理 */
async function publish({ db, root, log, alive, waitMs = 60_000 }: DocumentOptions, file: File): Promise<void> {
  await withRecords({ db, root }, async (locked) => {
    alive();
    if (await isProcessed(db, file.id)) return;
    const library = readGood(root);
    if (!library.references.some((r) => r.record.ref_id === file.refId)) throw new UserError(`${file.refId} 的出处已不在记录里，没有发布`);
    const pages = await listPages(db, file.id);
    const ctx: AuditContext = { ...contextOf(library, file), pages: readyPages(pages) };
    const rows = (await listConclusions(db, file.id)).filter((r) => !r.settled);
    const where = knowledgeFile(file);
    // 上次写好文件后中断的，已经在这个文件里，不再写一遍；其间改过的也不覆盖
    const written = new Set(library.knowledge.filter((k) => k.where === where).map((k) => k.record.record_id));
    const reserved = await reservedRecordIds(db);
    const others = new Set(library.knowledge.filter((k) => k.where !== where).map((k) => k.record.record_id));
    const earlier = await readEarlier(db, library, file, ctx);
    const twins = twinsIn(earlier, rows);
    const keptTerms = [...await draftTermIds(db), ...(await pendingChanges(db)).flatMap((c) => (c.kind === 'term' ? [c.target, ...(c.payload.into ? [c.payload.into.id] : [])] : []))];

    type Row = (typeof rows)[number];
    const isWritten = (row: Row) => Boolean(row.recordId && written.has(row.recordId));
    /** 没有通过检查的和原因 */
    const failed = new Map<number, string>();
    const contents = new Map<number, DocumentConclusion['record']>();
    for (const row of rows) {
      if (isWritten(row) || twins.has(row)) continue;
      const again = row.reason ? undefined : auditConclusion(reclaim(row), ctx);
      const reason = row.reason ?? ([...again!.final, ...again!.problems].join('；') || (row.reviewed ? '' : '没有复核'));
      if (reason) failed.set(row.id, reason);
      else contents.set(row.id, again!.record);
    }

    /** 按现在知道的哪些没有通过，算出每条怎么办；又发现有没有通过的，记进 failed 并返回 undefined */
    const decide = () => {
      const outcomes = settle(rows.map((row) => ({ row, failed: failed.has(row.id) })), earlier);
      const units = metricUnits(library);
      const used = [...reserved];
      const before = failed.size;
      const made = {
        chosen: [] as Chosen<Row>[], held: [] as { row: Row; reason?: string; related: Earlier[] }[], repeated: [] as Row[],
        /** 被换掉的旧结论 */
        old: [] as Earlier[],
      };
      for (const row of rows) {
        const outcome = outcomes.get(row.id)!;
        const reason = failed.get(row.id);
        if (isWritten(row)) made.chosen.push({ row, recordId: row.recordId! });
        else if (outcome.as === 'repeated') made.repeated.push(row);
        else if (outcome.as === 'asks' || reason) made.held.push({ row, ...(reason ? { reason } : {}), related: outcome.as === 'asks' ? outcome.related : [] });
        else {
          const content = contents.get(row.id)!;
          const { metric, unit } = content;
          const usedUnit = metric ? units.get(metric) : undefined;
          if (usedUnit && usedUnit !== unit) {
            failed.set(row.id, `指标“${metric}”在库里用 ${usedUnit}，这一条用 ${unit}，同一指标只用一种单位`);
            continue;
          }
          const replaced = outcome.as === 'replaces' ? outcome.old : undefined;
          const recordId = replaced?.entry.recordId ?? (row.recordId && !others.has(row.recordId) ? row.recordId : nextRecordId(library, used));
          const record = toRecord(recordId, content);
          if ('problem' in record) {
            failed.set(row.id, record.problem);
            continue;
          }
          if (!replaced) used.push(recordId);
          if (metric && unit) units.set(metric, unit);
          made.chosen.push({ row, recordId, record, ...(replaced ? { where: replaced.entry.where, oldTerms: replaced.row.terms } : {}) });
          if (replaced) made.old.push(replaced);
        }
      }
      return failed.size > before ? undefined : made;
    };

    /** 不留的新结论，以及被换掉的旧结论 */
    const goneOf = ({ repeated, old }: Pick<NonNullable<ReturnType<typeof decide>>, 'repeated' | 'old'>) => [...repeated.map((r) => r.id), ...old.map((e) => e.row.id)];
    let withTerms = true;
    let cleanup = true;
    let made: NonNullable<ReturnType<typeof decide>>;
    let changes: Changes;
    let terms: { id: number; terms: FoundTerm[] }[];
    let dropped: string[] = [];
    for (;;) {
      const next = decide();
      if (!next) continue;
      made = next;
      ({ changes, terms } = plan(root, library, file, where, made.chosen, withTerms));
      const cited = [...keptTerms, ...await documentTermIds(db, goneOf(made)), ...terms.flatMap((t) => t.terms.map((x) => x.id))];
      dropped = cleanup && withTerms ? dropReplacedTerms(root, library, changes, made.old.flatMap((e) => (e.row.terms ?? []).map((t) => t.id)), cited) : [];
      const errors = changes.size ? tryChanges(root, changes) : [];
      if (!errors.length) break;
      // 只退下没有通过记录检查的那几条，其余的重新算一遍
      const reasons = reasonsOf(errors, made.chosen.filter((c) => c.record).map((c) => c.recordId));
      if (reasons.size) for (const c of made.chosen) { if (c.record && reasons.has(c.recordId)) failed.set(c.row.id, reasons.get(c.recordId)!); }
      else if (dropped.length) cleanup = false;
      else if (withTerms && terms.length) {
        withTerms = false;
        log('warn', `候选用语没有写入：${errors.map((e) => e.message).join('；')}`);
      } else {
        throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${listErrors(errors)}`);
      }
    }
    const { chosen, held, repeated } = made;

    // 换掉已有的，编号本来就在文件里，先存下会被当成已经写好
    await reserveConclusionIds(db, chosen.filter((c) => !c.where).map((c) => ({ id: c.row.id, recordId: c.recordId })));
    const disabled = await disabledIds(db);
    /** 已发布的那一条这次写入以后的内容 */
    const now = ({ entry }: { entry: { recordId: string } }) => {
      const record = chosen.find((c) => c.where && c.recordId === entry.recordId)?.record ?? library.knowledge.find((k) => k.record.record_id === entry.recordId)!.record;
      return { record, hash: knowledgeHash(library, record), reviewed: Boolean(validReview(record, knowledgeHash(library, record)).reviewedBy), disabled: disabled.has(entry.recordId) };
    };
    const drafts = held.map(({ row, reason, related }) => {
      const draft: ConclusionDraft = toDraft(file.domainId, row);
      if (!related.length) return { id: row.id, reason: reason!, draft };
      // 复核指出的可能是待处理或不收录的一条，同一处已发布的仍可以换掉
      const first = related.find((e) => e.entry);
      if (!first) return { id: row.id, reason: reasonFor(related, now, reason), draft };
      const { record, hash } = now({ entry: first.entry! });
      const { reviewed_by = null, reviewed_on = null, reviewed_hash = null, severity = null } = record;
      // 没有人动过的，全是程序写的
      const added = addedTo(record, first.state === 'free' ? [record] : extractedFrom(first.row, ctx).map((of) => of()), draft.record);
      return { id: row.id, reason: reasonFor(related, now, reason), draft: { ...draft, replaces: first.entry!.recordId, base: { hash, review: { reviewed_by, reviewed_on, reviewed_hash, severity }, added, related: related.flatMap((e) => (e.entry ? [e.entry.recordId] : [])) } } };
    });
    const replaced = chosen.filter((c) => c.where).map((c) => ({ id: c.row.id, recordId: c.recordId }));
    let stale: string[] = [];
    const done = await commitRecords({ db, root, alive: () => { alive(); locked(); } }, changes, {
      settle: (tx) => finishDocument(tx, file.id, { held: drafts, terms, replaced, gone: goneOf(made) }),
      words: { action: '处理', untouched: '记录没有改动', still: '，结论都已存下，重试时直接发布' },
      onPublished: (titles) => { stale = titles; },
    });
    if (done === null) return;
    log('ok', chosen.length ? `已发布 ${chosen.length} 条结论${replaced.length ? `，其中 ${replaced.length} 条换掉以前没有核对过的` : ''}` : '没有可以发布的结论');
    if (repeated.length) log('ok', `${repeated.length} 条与以前的完全相同，没有重复收录`);
    if (dropped.length) log('ok', `候选用语 ${dropped.join('、')} 已没有内容用到，从用语表删去`);
    const wrong = held.filter((h) => h.reason).length;
    if (wrong) log('warn', `${wrong} 条没有通过检查，已进入待处理`);
    if (held.length > wrong) log('warn', `${held.length - wrong} 条可能与以前的结论是同一件事，已进入待处理`);
    if (stale.length) log('warn', staleNote(stale));
  }, waitMs);
}

/** 要发布的一条；没有 record 的上次已经写好。where 是换掉已有的一条时它所在的文件，oldTerms 是那一条的用语 */
interface Chosen<R> { row: R; recordId: string; record?: KnowledgeRecord; where?: string; oldTerms?: FoundTerm[] | null }
/** 写入哪些文件。新增的候选用语以现在的用语表为准，叫法相同的用已有的 */
function plan(root: string, library: Library, file: File, where: string, chosen: Chosen<{ id: number; terms: FoundTerm[] | null }>[], withTerms: boolean): { changes: Changes; terms: { id: number; terms: FoundTerm[] }[] } {
  const changes: Changes = new Map();
  const edits = chosen.flatMap((c) => (c.record ? [{ where: c.where ?? where, recordId: c.recordId, record: c.record }] : []));
  for (const path of new Set(edits.map((e) => e.where))) {
    const own = edits.filter((e) => e.where === path);
    const source = existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '';
    const old = parse(source) as Partial<KnowledgeFile> | null;
    changes.set(path, old?.knowledge?.length ? editKnowledgeFile(source, own) : stringify({ ...(old?.references?.length ? { references: old.references } : {}), knowledge: own.map((e) => e.record) }, { lineWidth: 0 }));
  }
  const words = wordsFor(library, file.domainId, []);
  const present = new Map(words.terms.map((t) => [t.id, t]));
  const named = (ids: (string | undefined)[], all: Map<string, FoundTerm>) => ids.flatMap((id) => { const now = all.get(id ?? ''); return now ? [{ id: now.id, kind: now.kind, name: now.name }] : []; });
  // 对应用语没有做成的，沿用换掉的那一条的；用语表里已经没有的不写回去。两条都没有对应过的仍空着
  const inherited = chosen.flatMap(({ row, oldTerms }) => (!row.terms && oldTerms ? [{ id: row.id, terms: named(oldTerms.map((t) => t.id), present) }] : []));
  if (!withTerms) return { changes, terms: inherited };
  const wanted = [...new Map(chosen.flatMap((c) => c.row.terms ?? []).map((t) => [t.id, t])).values()];
  const { added, resolved } = termsOf({ new_terms: wanted.filter((t) => present.get(t.id)?.name !== t.name) }, words);
  // 通用用语表要到有了第一条通用用语才有
  if (added.length && file.domainId === COMMON && !existsSync(join(root, COMMON_TERMS))) {
    changes.set(COMMON_TERMS, stringify({ structure_terms: added.map(({ id, kind, name, key }) => ({ id, kind, name, key, candidate: true })) }, { lineWidth: 0 }));
  } else if (added.length) addTerms(root, changes, file.domainId, added);
  const all = new Map([...words.terms, ...added].map((t) => [t.id, t]));
  return {
    changes,
    terms: [...inherited, ...chosen.flatMap(({ row }) => (row.terms ? [{ id: row.id, terms: named(row.terms.map((t) => resolved.get(t.id)), all) }] : []))],
  };
}
