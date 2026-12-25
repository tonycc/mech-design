// 处理一份论文、标准或手册：提取文字、识别扫描页、拆成单条结论、复核、对应标准用语、发布。
// 每页、每批做完就存进采集库，重试时接着做。锁的先后：占着抓取锁领任务并占住它（jobs.ts），随即让出抓取锁；
// 调用模型时只占着任务，最后用 withRecords 再取抓取锁写入。两把锁都是拿不到就放弃，等也有时限，不会互相等死

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  callModel, clearPages, countPageTries, countReviewTries, type Db, type DocumentConclusion, type DocumentPage, finishDocument, getUpload, isProcessed, type Job, listConclusions, listPages, ModelAnswerError, ModelCallError, type NewConclusion,
  reopenPages, replaceConclusions, requireStepModel, rescanPages, reserveConclusionIds, reservedRecordIds, saveConclusionReviews, saveConclusions, saveConclusionTerms, savePage, savePages, type UploadedFile, UserError,
} from '@mech-design/server';
import { type DocumentKind, isDocumentKind, isSameModel, type JobStep, type KnowledgeFile, type KnowledgeRecord, type LogLevel, type ModelStep, type UploadFormat } from '@mech-design/shared';
import { parse, stringify } from 'yaml';
import { commitRecords, withRecords } from '../commit-records.ts';
import { type Changes, readGood, tryChanges } from '../family-records.ts';
import { COMMON, type Library, readLibrary } from '../library.ts';
import { staleNote } from '../sync-index.ts';
import { addTerms } from '../resolve-term.ts';
import { type Ask, termsOf } from '../split-claims.ts';
import { callErrorCounter, type SplitTools, wordsFor } from '../split-family.ts';
import { auditConclusion, type AuditContext, type Checked, type FoundTerm, reclaim, toDraft, toRecord } from './document-audit.ts';
import { judgePage, onlyRepeated, pageNames, readPassages } from './document-pages.ts';
import { verifyFileBytes } from './extract-text.ts';
import { nextRecordId } from './manual-knowledge.ts';
import { PageProblem, type PdfLimits, PdfReader } from './pdf-reader.ts';
import { ATTEMPTS, type Batch, findRepeats, matchTerms, recognize, reviewConclusions, reviseConclusions, splitBatch, type SplitContext } from './split-document.ts';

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

/** 一次给模型的页数和字数 */
const BATCH_PAGES = 4;
const BATCH_SIZE = 9000;
const TERMS_AT_ONCE = 20;
/** 一次复核几条 */
const REVIEW_AT_ONCE = 8;
/** 一件也没有做成，就连着这么多件给不出能用的回答：多半是模型不合适，停下，免得一直花钱 */
const MAX_UNUSABLE = 3;
/** 同一件超时或对方出错这么多次，其他的又都做得成，就跳过它 */
const MAX_BROKEN = 3;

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

async function modelsFor({ db, split: { secret, call }, alive }: DocumentOptions, steps: ModelStep[]) {
  const models = new Map<ModelStep, Awaited<ReturnType<typeof requireStepModel>>>();
  for (const step of steps) models.set(step, await requireStepModel(db, step, secret));
  const of = (step: ModelStep) => models.get(step)!;
  // 每次都是新的会话，复核看不到拆解时的对话
  const ask: Ask = (step, request) => {
    alive();
    return callModel(of(step), request, call);
  };
  return { ask, of };
}

interface Work<T> {
  /** 做一件，做成就存下 */
  run: (item: T) => Promise<unknown>;
  /** 能不能分成两半再试 */
  halve: (item: T) => T[] | undefined;
  /** 以前没有做成过几次 */
  tries: (item: T) => number;
  countTry: (items: T[]) => Promise<unknown>;
  /** 始终处理不了的，写明原因、跳过 */
  giveUp: (item: T, why: string) => Promise<unknown>;
  /** 这一步以前做成过 */
  worked: boolean;
  /** 跳过这几件以后，还有没有能用的；没有就算整份没有做成 */
  usable: (worked: boolean) => boolean | Promise<boolean>;
  warn: (item: T, message: string) => void;
}
/**
 * 逐件调用模型。只是这一件处理不了的（对方不接受、拒绝回答、始终答得不能用），跳过它，其余照常；网络、密钥、额度这类问题每件都会遇到，停下。
 * 超时和对方出错分不清是哪一种：这次先停下，同一件出了 MAX_BROKEN 次、别的又做得成的才跳过。返回没有做的和原因
 */
async function eachOf<T>(items: T[], work: Work<T>): Promise<{ left: T[]; failure: string }> {
  const queue = [...items];
  const errors = callErrorCounter();
  const first = !work.worked && items.every((x) => !work.tries(x));
  let { worked } = work;
  let failure = '';
  const doomed: { item: T; why: string }[] = [];
  const left: T[] = [];
  const again: T[] = [];
  while (queue.length) {
    const item = queue.shift()!;
    try {
      await work.run(item);
      worked = true;
      errors.reset();
      continue;
    } catch (e) {
      if (!(e instanceof ModelCallError || e instanceof ModelAnswerError)) throw e;
      failure = e.message;
      const own = e instanceof ModelAnswerError || e.rejected;
      const halves = own ? work.halve(item) : undefined;
      if (halves) {
        work.warn(item, `${e.message}。分开再试`);
        queue.unshift(...halves);
        continue;
      }
      work.warn(item, e.message);
      if (own || (e instanceof ModelCallError && e.broken && work.tries(item) + 1 >= MAX_BROKEN)) {
        doomed.push({ item, why: e.message });
        if (first && !worked && doomed.length >= MAX_UNUSABLE) break;
        continue;
      }
      left.push(item);
      if (e instanceof ModelCallError && e.broken) again.push(item);
      if (e instanceof ModelCallError && errors.stop(e)) break;
    }
  }
  const stopped = first && !worked && doomed.length >= MAX_UNUSABLE;
  if (doomed.length && (stopped || !(await work.usable(worked)))) {
    failure = `${doomed.at(-1)!.why}${stopped ? `。开头 ${doomed.length} 次都没有做成，请核对这一步所选的模型；再重试仍做不成的会跳过` : ''}`;
    left.unshift(...doomed.map((d) => d.item));
    again.push(...doomed.map((d) => d.item));
  } else {
    for (const { item, why } of doomed) await work.giveUp(item, why);
  }
  if (again.length) await work.countTry(again);
  return { left: [...left, ...queue], failure };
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
  if (!pages.some((p) => p.split)) for (const no of onlyRepeated(pages.filter((p) => !p.scanned))) await savePage(db, file.id, no, { state: 'to_scan', scanned: true, text: '', pictures: false });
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
const metricUnits = (library: Library) => new Map(library.knowledge.flatMap(({ record }) => (record.metric && record.unit ? [[record.metric, record.unit] as [string, string]] : [])));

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
/** 存下的样子。原文本身缺少的，或已经拆满次数的，不再改；其余等着改 */
function toStore(c: Checked, attempts: number, batch: number): NewConclusion {
  const problems = [...c.final, ...c.problems].join('；');
  const done = Boolean(c.final.length) || attempts >= ATTEMPTS;
  return { pageNo: c.quotes.find((q) => q.page)?.page ?? batch, batch, record: c.record, quotes: c.quotes, language: c.language, attempts, reason: problems && done ? problems : null, objection: problems && !done ? problems : null };
}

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

/** 去掉前后两批都给出的 */
async function settleRepeats({ db, log }: DocumentOptions, file: File): Promise<void> {
  const { drop, doubtful } = findRepeats(await listConclusions(db, file.id));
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

/** 由模型判断原文是否支持每条结论。不支持的带着理由改，改后重新核对、复核；拆和改合计最多 ATTEMPTS 次。每批的结果都存下，重试时接着做 */
async function review(options: DocumentOptions, file: File, ask: Ask, sameModel: boolean): Promise<void> {
  const { db, root, log, progress } = options;
  const pages = await listPages(db, file.id);
  const ctx = splitContext(root, file, pages);
  const ready = readyPages(pages);
  const brief = (rows: { record: DocumentConclusion['record'] }[], problems: string[]) => rows.map((r, i) => `${r.record.statement.slice(0, 40)}：${problems[i]}`).join('\n');
  const halve = ({ rows }: Group) => (rows.length > 1 ? [rows.slice(0, Math.ceil(rows.length / 2)), rows.slice(Math.ceil(rows.length / 2))].map((half) => groupsOf(half, ready)).flat() : undefined);
  const name = (g: Group) => pageNames(file.format, g.pages.map((p) => p.no));
  const common = { halve, tries: (g: Group) => Math.max(...g.rows.map((r) => r.tries)), countTry: (all: Group[]) => countReviewTries(db, all.flatMap((g) => g.rows.map((r) => r.id))), warn: (g: Group, message: string) => log('warn', `${name(g)}：${message}`) };
  let passed = 0;
  for (;;) {
    await settleRepeats(options, file);
    const rows = (await listConclusions(db, file.id)).filter((r) => !r.settled && !r.reason);
    const worked = rows.some((r) => r.reviewed);
    // 以前试过的，再不行就进入待处理，不再停下
    const usable = (now: boolean) => now || rows.some((r) => r.tries);

    const toRevise = rows.filter((r) => r.objection);
    if (toRevise.length) {
      const { left, failure } = await eachOf(groupsOf(toRevise, ready), {
        ...common, worked, usable,
        run: async (g) => {
          let revised: Checked[][];
          let failed = '';
          try {
            revised = await reviseConclusions(ask, around(ready, g.pages), ctx, g.rows.map((r) => ({ ...r, problem: r.objection! })));
          } catch (e) {
            // 答得不能用也算改过一次；太长的分开再改
            if (!(e instanceof ModelAnswerError) || (e.cut && g.rows.length > 1)) throw e;
            revised = g.rows.map(() => []);
            failed = e.message;
          }
          const next = g.rows.flatMap((r, i): NewConclusion[] => {
            const attempts = r.attempts + 1;
            if (revised[i]!.length) return revised[i]!.map((c) => toStore(c, attempts, r.batch));
            const { pageNo, batch, record, quotes, language, objection } = r;
            return [{ pageNo, batch, record, quotes, language, attempts, reason: attempts >= ATTEMPTS ? objection : null, objection: attempts >= ATTEMPTS ? null : objection }];
          });
          await replaceConclusions(db, file.id, g.rows.map((r) => r.id), next);
          await progress();
          const wrong = next.filter((c) => c.reason ?? c.objection);
          log(wrong.length ? 'warn' : 'ok', `${name(g)}：按意见修改 ${g.rows.length} 条${failed ? `，回答不能用。${failed}` : ''}${wrong.length ? `，${wrong.length} 条仍没有通过核对。${brief(wrong, wrong.map((c) => (c.reason ?? c.objection)!))}` : ''}`);
        },
        giveUp: (g, why) => saveConclusionReviews(db, g.rows.map((r) => ({ id: r.id, objection: null, reason: `${r.objection}。没有改成：${why}` }))),
      });
      if (left.length) throw new UserError(`${left.reduce((n, g) => n + g.rows.length, 0)} 条结论没有改完：${failure}`);
      continue;
    }

    const waiting = rows.filter((r) => !r.reviewed);
    if (!waiting.length) break;
    const { left, failure } = await eachOf(groupsOf(waiting, ready), {
      ...common, worked, usable,
      run: async (g) => {
        const said = await reviewConclusions(ask, g.pages, ctx, g.rows);
        await saveConclusionReviews(db, g.rows.map((r, i) => {
          const result = said[i];
          if (result === null) return { id: r.id, reviewed: true, sameModel };
          if (result === undefined) return { id: r.id, reason: '没有复核：模型没有给出这一条的结果' };
          const objection = `复核认为原文不支持：${result}`;
          return { id: r.id, sameModel, ...(r.attempts >= ATTEMPTS ? { reason: objection } : { objection }) };
        }));
        await progress();
        const against = g.rows.flatMap((r, i) => (typeof said[i] === 'string' ? [{ r, why: said[i] }] : []));
        const missed = said.filter((x) => x === undefined).length;
        passed += g.rows.length - against.length - missed;
        if (against.length) log('warn', `${name(g)}：${against.length} 条原文不支持。${brief(against.map((x) => x.r), against.map((x) => x.why))}`);
        if (missed) log('warn', `${name(g)}：${missed} 条没有给出复核结果，发布时进入待处理`);
      },
      giveUp: (g, why) => saveConclusionReviews(db, g.rows.map((r) => ({ id: r.id, reason: `没有复核：${why}` }))),
    });
    if (left.length) throw new UserError(`${left.reduce((n, g) => n + g.rows.length, 0)} 条结论没有复核完：${failure}`);
  }
  if (passed) log('ok', `${passed} 条通过复核${sameModel ? '，同模型复核' : ''}`);
}

async function match({ db, root, log, progress }: DocumentOptions, file: File, ask: Ask): Promise<void> {
  const rows = (await listConclusions(db, file.id)).filter((r) => !r.settled);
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
      found = part.map(() => []);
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
    const taken = [...(await reservedRecordIds(db))];
    const others = new Set(library.knowledge.filter((k) => k.where !== where).map((k) => k.record.record_id));
    const units = metricUnits(library);

    const held = new Map<number, { row: (typeof rows)[number]; reason: string }>();
    const chosen: { row: (typeof rows)[number]; recordId: string; record?: KnowledgeRecord }[] = [];
    for (const row of rows) {
      if (row.recordId && written.has(row.recordId)) {
        chosen.push({ row, recordId: row.recordId });
        continue;
      }
      const again = row.reason ? undefined : auditConclusion(reclaim(row), ctx);
      let reason = row.reason ?? ([...again!.final, ...again!.problems].join('；') || (row.reviewed ? '' : '没有复核'));
      const { metric, unit } = row.record;
      const used = metric ? units.get(metric) : undefined;
      if (!reason && used && used !== unit) reason = `指标“${metric}”在库里用 ${used}，这一条用 ${unit}，同一指标只用一种单位`;
      if (reason) {
        held.set(row.id, { row, reason });
        continue;
      }
      const recordId = row.recordId && !others.has(row.recordId) ? row.recordId : nextRecordId(library, taken);
      const record = toRecord(recordId, again!.record);
      if ('problem' in record) {
        held.set(row.id, { row, reason: record.problem });
        continue;
      }
      taken.push(recordId);
      if (metric && unit) units.set(metric, unit);
      chosen.push({ row, recordId, record });
    }

    // 记录检查不通过的，只退下那几条
    let withTerms = true;
    let changes: Changes;
    let terms: { id: number; terms: FoundTerm[] }[];
    for (;;) {
      ({ changes, terms } = plan(root, library, file, where, chosen, withTerms));
      const errors = changes.size ? tryChanges(root, changes) : [];
      if (!errors.length) break;
      const reasons = reasonsOf(errors, chosen.filter((c) => c.record).map((c) => c.recordId));
      if (reasons.size) {
        for (const c of chosen.filter((x) => reasons.has(x.recordId))) {
          held.set(c.row.id, { row: c.row, reason: reasons.get(c.recordId)! });
          chosen.splice(chosen.indexOf(c), 1);
        }
      } else if (withTerms && terms.length) {
        withTerms = false;
        log('warn', `候选用语没有写入：${errors.map((e) => e.message).join('；')}`);
      } else {
        throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${listErrors(errors)}`);
      }
    }

    await reserveConclusionIds(db, chosen.map((c) => ({ id: c.row.id, recordId: c.recordId })));
    const drafts = [...held.values()].map(({ row, reason }) => ({ id: row.id, reason, draft: toDraft(file.domainId, row) }));
    let stale: string[] = [];
    const done = await commitRecords({ db, root, alive: () => { alive(); locked(); } }, changes, {
      settle: (tx) => finishDocument(tx, file.id, drafts, terms),
      words: { action: '处理', untouched: '记录没有改动', still: '，结论都已存下，重试时直接发布' },
      onPublished: (titles) => { stale = titles; },
    });
    if (done === null) return;
    log('ok', chosen.length ? `已发布 ${chosen.length} 条结论` : '没有可以发布的结论');
    if (held.size) log('warn', `${held.size} 条没有通过检查，已进入待处理`);
    if (stale.length) log('warn', staleNote(stale));
  }, waitMs);
}

/** 写入哪些文件。新增的候选用语以现在的用语表为准，叫法相同的用已有的 */
function plan(root: string, library: Library, file: File, where: string, chosen: { row: { id: number; terms: FoundTerm[] | null }; record?: KnowledgeRecord }[], withTerms: boolean): { changes: Changes; terms: { id: number; terms: FoundTerm[] }[] } {
  const changes: Changes = new Map();
  const records = chosen.flatMap((c) => c.record ?? []);
  if (records.length) {
    const full = join(root, where);
    const old = existsSync(full) ? (parse(readFileSync(full, 'utf8')) as Partial<KnowledgeFile> | null) : null;
    changes.set(where, stringify({ ...(old?.references?.length ? { references: old.references } : {}), knowledge: [...(old?.knowledge ?? []), ...records] }, { lineWidth: 0 }));
  }
  if (!withTerms) return { changes, terms: [] };
  const words = wordsFor(library, file.domainId, []);
  const present = new Map(words.terms.map((t) => [t.id, t]));
  const wanted = [...new Map(chosen.flatMap((c) => c.row.terms ?? []).map((t) => [t.id, t])).values()];
  const { added, resolved } = termsOf({ new_terms: wanted.filter((t) => present.get(t.id)?.name !== t.name) }, words);
  // 通用用语表要到有了第一条通用用语才有
  if (added.length && file.domainId === COMMON && !existsSync(join(root, COMMON_TERMS))) {
    changes.set(COMMON_TERMS, stringify({ structure_terms: added.map(({ id, kind, name, key }) => ({ id, kind, name, key, candidate: true })) }, { lineWidth: 0 }));
  } else if (added.length) addTerms(root, changes, file.domainId, added);
  const all = new Map([...words.terms, ...added].map((t) => [t.id, t]));
  return {
    changes,
    terms: chosen.map(({ row }) => ({
      id: row.id, terms: (row.terms ?? []).flatMap((t) => { const now = all.get(resolved.get(t.id) ?? ''); return now ? [{ id: now.id, kind: now.kind, name: now.name }] : []; }),
    })),
  };
}
