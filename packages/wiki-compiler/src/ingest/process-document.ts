// 处理一份论文、标准或手册：提取文字、识别扫描页、拆成单条结论、对应标准用语、发布。
// 每页、每批做完就存进采集库，重试时接着做；调用模型时不占抓取锁，只在最后写入时占用

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  callModel, type Db, type DocumentPage, finishDocument, getUpload, isProcessed, type Job, listConclusions, listPages, ModelAnswerError, ModelCallError, requireStepModel, rescanPages, reserveConclusionIds, reservedRecordIds,
  saveConclusions, saveConclusionTerms, savePage, savePages, type UploadedFile, UserError, waitForFetchLock,
} from '@mech-design/server';
import { type DocumentKind, isDocumentKind, type JobStep, type KnowledgeFile, type KnowledgeRecord, type LogLevel, type ModelStep, type UploadFormat } from '@mech-design/shared';
import { parse, stringify } from 'yaml';
import { commitRecords } from '../commit-records.ts';
import { type Changes, readGood, tryChanges } from '../family-records.ts';
import { COMMON, type Library, readLibrary } from '../library.ts';
import { addTerms } from '../resolve-term.ts';
import { type Ask, termsOf } from '../split-claims.ts';
import { callErrorCounter, type SplitTools, wordsFor } from '../split-family.ts';
import { auditConclusion, type AuditContext, type Checked, type FoundTerm, reclaim, toDraft, toRecord } from './document-audit.ts';
import { pageNames, readDocument } from './document-pages.ts';
import { eachPdfImage } from './extract-text.ts';
import { nextRecordId } from './manual-knowledge.ts';
import { type Batch, isRepeat, matchTerms, recognize, splitBatch, type SplitContext } from './split-document.ts';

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
  /** 等抓取锁最多试几次，每次隔一秒 */
  lockTries?: number;
}
type File = UploadedFile & { kind: DocumentKind; format: UploadFormat; path: string; refId: string };

/** 一次给模型的页数和字数 */
const BATCH_PAGES = 4;
const BATCH_SIZE = 9000;
const TERMS_AT_ONCE = 20;
/** 连续这么多次给不出能用的回答就停下，免得一直花钱 */
const MAX_UNUSABLE = 2;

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
    const unclear = (await listPages(db, doc.id)).filter((p) => p.state === 'unclear').map((p) => p.no);
    return unclear.length ? `${pageNames(doc.format, unclear)}识别不清，没有从中提炼` : undefined;
  };
  // 上次写入以后、任务结束以前中断的
  if (doc.processedAt) return summary();

  enter('extract');
  await extract(options, doc);
  let pages = await listPages(db, doc.id);
  // 要用的模型都设置好才开始，免得花了钱才停下
  const scans = pages.some((p) => p.state === 'to_scan' || (p.state === 'unclear' && p.scanned && !pages.some((x) => x.state === 'ready')));
  enter(scans ? 'scan' : 'conclusions');
  const ask = await modelsFor(options, [...(scans ? ['scan' as const] : []), 'conclusions', 'terms']);
  if (scans) await scan(options, doc, ask);
  pages = await listPages(db, doc.id);
  if (!pages.some((p) => p.state === 'ready')) throw new UserError(pages.some((p) => p.state === 'unclear') ? '没有一页能识别清楚，请核对原件，或换一个能识别图片的模型再重试' : '文件里没有文字');

  enter('conclusions');
  await split(options, doc, pages, ask);
  enter('terms');
  await match(options, doc, ask);
  enter('publish');
  await publish(options, doc);
  return summary();
}

async function modelsFor({ db, split: { secret, call }, alive }: DocumentOptions, steps: ModelStep[]): Promise<Ask> {
  const models = new Map<ModelStep, Awaited<ReturnType<typeof requireStepModel>>>();
  for (const step of steps) models.set(step, await requireStepModel(db, step, secret));
  return (step, request) => {
    alive();
    return callModel(models.get(step)!, request, call);
  };
}

function bytesOf(root: string, { path }: File): Buffer {
  const abs = join(root, path);
  if (!existsSync(abs)) throw new UserError(`找不到已保存的原件：${path}`);
  return readFileSync(abs);
}

async function extract({ db, root, log, progress }: DocumentOptions, file: File): Promise<void> {
  if ((await listPages(db, file.id)).length) return;
  const pages = await readDocument(file.format, bytesOf(root, file));
  if (!pages.length) throw new UserError('文件里没有文字');
  await savePages(db, file.id, pages);
  await progress();
  const of = (state: DocumentPage['state']) => pages.filter((p) => p.state === state);
  const unit = file.format === 'pdf' ? '页' : '段';
  const [scans, blank] = [of('to_scan'), of('blank')];
  log('ok', `共 ${pages.length} ${unit}${scans.length ? `，${pageNames(file.format, scans.map((p) => p.no))}是扫描页` : ''}${blank.length ? `，${pageNames(file.format, blank.map((p) => p.no))}是空白页` : ''}`);
  for (const p of of('unclear')) log('warn', `${pageNames(file.format, [p.no])}：${p.problem}`);
}

async function scan({ db, root, log, progress }: DocumentOptions, file: File, ask: Ask): Promise<void> {
  // 上次一页也没有识别出来的，重试时全部再识别
  if (!(await listPages(db, file.id)).some((p) => p.state === 'ready' || p.state === 'to_scan')) await rescanPages(db, file.id);
  const waiting = (await listPages(db, file.id)).filter((p) => p.state === 'to_scan').map((p) => p.no);
  const left = new Set(waiting);
  const errors = callErrorCounter();
  let failure = '';
  class Stop extends Error {}
  try {
    await eachPdfImage(bytesOf(root, file), waiting, async (no, jpeg) => {
      const name = pageNames(file.format, [no]);
      try {
        const { text, problem } = await recognize(ask, jpeg);
        await savePage(db, file.id, no, problem ? { state: 'unclear', text, problem } : { state: 'ready', text });
        await progress();
        errors.reset();
        left.delete(no);
        log(problem ? 'warn' : 'ok', `${name}：${problem ? `识别不清。${problem}` : '已识别'}`);
      } catch (e) {
        if (!(e instanceof ModelCallError)) throw e;
        failure = e.message;
        log('warn', `${name}：${e.message}`);
        if (errors.stop(e)) throw new Stop();
      }
    });
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
  }
  if (left.size) throw new UserError(`${pageNames(file.format, [...left])}没有识别：${failure}`);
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
    if (last && last.at(-1)!.no === page.no - 1 && last.length < BATCH_PAGES && size + page.text.length <= BATCH_SIZE) {
      last.push(page);
      size += page.text.length;
    } else {
      batches.push([page]);
      size = page.text.length;
    }
  }
  return batches;
}

async function split({ db, root, log, progress }: DocumentOptions, file: File, pages: DocumentPage[], ask: Ask): Promise<void> {
  const library = readLibrary(root);
  const ctx: SplitContext = { ...contextOf(library, file), title: file.title, metrics: metricUnits(library), scanned: new Set(pages.filter((p) => p.scanned).map((p) => p.no)) };
  const ready = new Map(pages.filter((p) => p.state === 'ready').map((p) => [p.no, p]));
  const queue = batchesOf(pages);
  const errors = callErrorCounter();
  let unusable = 0;
  const failed: number[] = [];
  let failure = '';
  while (queue.length) {
    const own = queue.shift()!;
    const numbers = own.map((p) => p.no);
    const name = pageNames(file.format, numbers);
    const batch: Batch = { pages: own, before: ready.get(numbers[0]! - 1), after: ready.get(numbers.at(-1)! + 1) };
    try {
      const { conclusions, repeated: dropped } = await splitBatch(ask, batch, ctx, (message) => log('ok', message));
      const earlier = await listConclusions(db, file.id);
      const fresh = conclusions.filter((c) => !isRepeat(c, earlier));
      const reasonOf = (c: Checked) => [...c.final, ...c.problems].join('；') || null;
      await saveConclusions(db, file.id, numbers, fresh.map((c) => ({ pageNo: c.quotes.find((q) => q.page)?.page ?? numbers[0]!, record: c.record, quotes: c.quotes, language: c.language, reason: reasonOf(c) })));
      await progress();
      const held = fresh.filter(reasonOf);
      const repeated = conclusions.length - fresh.length + dropped;
      log(held.length ? 'warn' : 'ok', `${name}：${fresh.length} 条结论${held.length ? `，其中 ${held.length} 条没有通过检查，发布时进入待处理` : ''}${repeated ? `；另有 ${repeated} 条重复，没有计入` : ''}`);
      errors.reset();
      unusable = 0;
    } catch (e) {
      if (!(e instanceof ModelCallError || e instanceof ModelAnswerError)) throw e;
      if (e instanceof ModelAnswerError && e.cut && own.length > 1) {
        const half = Math.ceil(own.length / 2);
        queue.unshift(own.slice(0, half), own.slice(half));
        log('warn', `${name}：结论太多，一次写不完，分开再拆`);
        continue;
      }
      failed.push(...numbers);
      failure = e.message;
      log('warn', `${name}：${e.message}`);
      if (e instanceof ModelCallError ? errors.stop(e) : ++unusable >= MAX_UNUSABLE) break;
    }
  }
  const left = [...failed, ...queue.flat().map((p) => p.no)];
  if (left.length) throw new UserError(`${pageNames(file.format, left)}没有拆完：${failure}`);
}

async function match({ db, root, log, progress }: DocumentOptions, file: File, ask: Ask): Promise<void> {
  const rows = await listConclusions(db, file.id);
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
async function publish({ db, root, log, alive, lockTries = 60 }: DocumentOptions, file: File): Promise<void> {
  await waitForFetchLock(db, async (locked) => {
    alive();
    if (await isProcessed(db, file.id)) return;
    const library = readGood(root);
    if (!library.references.some((r) => r.record.ref_id === file.refId)) throw new UserError(`${file.refId} 的出处已不在记录里，没有发布`);
    const pages = await listPages(db, file.id);
    const ctx: AuditContext = { ...contextOf(library, file), pages: new Map(pages.filter((p) => p.state === 'ready').map((p) => [p.no, p])) };
    const rows = await listConclusions(db, file.id);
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
      let reason = row.reason ?? [...again!.final, ...again!.problems].join('；');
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
    const done = await commitRecords({ db, root, alive: () => { alive(); locked(); } }, changes, {
      settle: (tx) => finishDocument(tx, file.id, drafts, terms),
      settled: (tx) => isProcessed(tx, file.id),
      words: { action: '处理', untouched: '记录没有改动', still: '，结论都已存下，重试时直接发布' },
    });
    if (done === null) return;
    log('ok', chosen.length ? `已发布 ${chosen.length} 条结论` : '没有可以发布的结论');
    if (held.size) log('warn', `${held.size} 条没有通过检查，已进入待处理`);
  }, lockTries);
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
