// 运行一个任务：抓取、拆解，或处理一份上传的文档。写入的记录逐件立即生效。每一步开始前记下进度，出错或中断后从那一步继续

import {
  beginJob, BusyError, countOpen, claimJob, clearProblem, type Db, endJob, enqueueExtraction, enqueueJobs, fireSchedules, hasOpenJobs, holdJob, type Job, logJob, duePublications, pdfSiteDown, prunePending, registerNewFamilies, requeueJob, saveProblem, sourcesReady, updateJob, UserError,
} from '@mech-design/server';
import { AUTO, FETCH_RESULT, type BackgroundKind, type JobStep, type LogLevel } from '@mech-design/shared';
import { auditTables } from './audit-tables.ts';
import { backupIfDue, type BackupPlace, checkBackupDisk } from './backup.ts';
import { loadGood, loadLibrary, withRecords } from './commit-records.ts';
import type { Member } from './crawler.ts';
import { checkFamilyStatus, checkRequest, fetchFamily, type FetchOptions, missingIn, retryFamily } from './fetch-family.ts';
import type { PdfLimits } from './ingest/pdf-reader.ts';
import { processDocument } from './ingest/process-document.ts';
import { ingestUploadedPatent, registerUploads } from './ingest/upload-file.ts';
import { enqueueChanged, extractKnowledge } from './knowledge-extractor.ts';
import { familiesToLabel, labelNewSlots } from './label-slots.ts';
import type { Library } from './library.ts';
import { enqueueMerges, mergeParts } from './merge-terms.ts';
import { cleanNumber } from './patent-number.ts';
import { awaitingPdf, type PdfResult, savePdfs } from './sources/pdf-saver.ts';
import { splitHeld, type SplitTools, waitingIn } from './split-family.ts';

export interface JobOptions extends Pick<FetchOptions, 'db' | 'root' | 'tools' | 'pretendMissing'> {
  split: Omit<SplitTools, 'onStep' | 'spoil'>;
  onLog?: (level: LogLevel, message: string, job: Job) => void;
  /** 重试时不管有没有到时间 */
  retryAll?: boolean;
  /** 写入了新内容 */
  onPublish?: () => void;
  /** 写入文档的结论时，抓取锁被占用最多等多少毫秒 */
  waitMs?: number;
  /** 备份到哪里；开发环境不备份 */
  backup?: BackupPlace;
  /** 读 PDF 的上限，测试时改小 */
  pdf?: PdfLimits;
}
export interface JobResult { job: Job; state: 'done' | 'needs_slots' | 'failed'; problem?: string }
/** 已知原因的失败：写进任务，不当作程序出错 */
class StepFailed extends Error {}

const AFTER_SPLIT = '专利拆解完成';
const OUTCOME: Record<Member['outcome'], string> = FETCH_RESULT;

/** 另存 PDF 的结果。没有取到的不算任务失败，以后自动再试 */
function* pdfNotes({ saved, absent, failed, stopped, left }: PdfResult): Generator<[LogLevel, string]> {
  if (saved.length) yield ['ok', `已另存 ${saved.length} 件`];
  if (absent.length) yield ['ok', `数据源没有 PDF，用保存的网页代替：${absent.join('、')}`];
  for (const { publication, reason } of failed) yield ['warn', `${publication}：没有取到 PDF。${reason}`];
  if (stopped && left) yield ['warn', `还有 ${left} 件没有取 PDF，以后自动补上。${stopped}`];
}

/** 须占着抓取锁。任务失败时返回原因，不抛错；只有锁断开时抛错，任务留给下一个拿到锁的继续 */
async function runJob(options: JobOptions, job: Job, alive: () => void): Promise<JobResult> {
  const { db, root } = options;
  // 不是第一次运行的，上次可能已经写入了一部分
  const resumed = job.runs > 1;
  let step = job.step;
  let { targets } = job;
  let familyId = job.familyId ?? job.request;
  /** 这次有拆好的 */
  let extracting = step === 'publish_split';
  let written = resumed || job.kind === 'fetch' || job.kind === 'upload';
  // 按先后写入，等写完再进入下一步
  let writes = Promise.resolve();
  let writeError: unknown;
  const save = (work: () => Promise<unknown>) => { writes = writes.then(work).then(() => undefined, (e: unknown) => { writeError ??= e; }); };
  const flush = async () => {
    await writes;
    if (writeError) throw writeError;
  };
  const log = (level: LogLevel, message: string) => {
    const at = step;
    options.onLog?.(level, message, job);
    save(() => logJob(db, job.id, at, level, message));
  };
  const enter = (next: JobStep, change: Parameters<typeof updateJob>[2] = {}) => {
    step = next;
    save(() => updateJob(db, job.id, { step: next, ...change }));
  };
  /** 记录写入时已经生效，这里只记进度 */
  const publish = async (note = '已发布') => {
    await flush();
    alive();
    written = false;
    log('ok', note);
    options.onPublish?.();
  };
  /** 提炼设计知识另成一个任务，做不成也不影响专利。partly 时还有没拆完的，一件也没有拆成的家族不排 */
  const extract = async (partly = false) => {
    if (!extracting) return;
    const library = await loadLibrary(options);
    const ready = new Set(library.families.filter((f) => !partly || f.patents.some((p) => p.record.parse_state === 'elements_done')).map((f) => f.record.family_id));
    const families = familiesOf(library, targets).filter((id) => ready.has(id));
    // 抓取和上传的，算作它的最后一步
    const own = job.kind === 'fetch' || job.kind === 'upload' ? families.filter((id) => id === familyId) : [];
    await enqueueExtraction(db, own, { reason: AFTER_SPLIT, via: AUTO }, job.id);
    await enqueueExtraction(db, families.filter((id) => !own.includes(id)), { reason: job.kind === 'split' ? '专利重新拆解完成' : AFTER_SPLIT, via: AUTO });
  };
  const onWrite = () => { written = true; };
  const held = { job, alive };
  const fetching: FetchOptions = {
    ...options, onWrite,
    onMember: (m) => log(m.outcome === 'complete' ? 'ok' : 'warn', `${m.effective}：${OUTCOME[m.outcome]}${m.outcome !== 'complete' && m.problems.length ? `。${m.problems.join('；')}` : ''}`),
    onPlace: () => enter('place'),
    split: { ...options.split, onStep: (docId, message) => log('ok', `${docId}：${message}`) },
  };

  const run = async (): Promise<Omit<JobResult, 'job'>> => {
    if (step === 'check') {
      const { checked, failed } = await checkFamilyStatus(job.request, fetching, held, (docId, outcome) => log('warn', `${docId}：${'changed' in outcome ? `${outcome.changed}，已列入待查册` : outcome.problem}`));
      if (failed) throw new StepFailed(`${failed} 件没有查到，重试时只查这些`);
      log('ok', `已复查 ${checked} 件`);
      return { state: 'done' };
    }
    if (job.kind === 'label') {
      let done = 0;
      if (step === 'place') {
        const result = await labelNewSlots({
          db, root, jobId: job.id, ...options.split, onWrite,
          onResult: (title, found, problem) => {
            log(problem ? 'warn' : 'ok', `${title}：${[found, problem && `没有标成。${problem}`].filter(Boolean).join('；')}`);
            // 没有标成的不算进展，否则一直中断也停不下来
            if (!problem) save(() => updateJob(db, job.id, { interruptions: 0 }));
          },
        }, alive, job.request);
        ({ done } = result);
        if (result.error) {
          // 标好的已经生效，重试时接着标其余的
          if (written) await publish();
          throw new StepFailed(result.error);
        }
        enter('publish');
      }
      if (written) await publish(done ? `已发布 ${done} 个家族` : undefined);
      const left = familiesToLabel(await loadLibrary(options), job.request).length;
      return { state: 'done', ...(left ? { problem: `${left} 个家族没有标成，还在待处理中` } : {}) };
    }
    if (step === 'fetch' || step === 'place') {
      if (step === 'place') enter('fetch');
      if (job.kind === 'upload') {
        const uploadId = job.place.uploadId;
        if (!uploadId) throw new UserError('上传任务缺少原件记录');
        const result = await ingestUploadedPatent(uploadId, fetching, job.place, held);
        for (const n of result.notes) log('warn', n);
        if (result.state !== 'done') {
          log('warn', '没有写入，等待选定部位');
          return { state: 'needs_slots' };
        }
        familyId = result.familyId;
        targets = result.fetched;
      } else if (job.kind === 'retry') {
        const result = await retryFamily(familyId, fetching, held, resumed || options.retryAll === true);
        for (const n of result.notes) log('warn', n);
        targets = result.fetched;
      } else {
        if (job.kind === 'fetch' && job.place.query) log('ok', `检索式：${job.place.query}`);
        const input = job.kind === 'members' ? memberOf(await loadLibrary(options), familyId) : job.request;
        if (!input) return { state: 'done' };
        const known = new Set((await loadLibrary(options)).families.flatMap((f) => f.record.members));
        const result = await fetchFamily(input, fetching, job.place, held);
        for (const n of result.notes) log('warn', n);
        if (result.state !== 'done') {
          log('warn', result.state === 'needs_slots' ? '新家族没有指明品类，没有写入' : '没有写入，等待选定部位');
          return { state: 'needs_slots' };
        }
        familyId = result.familyId;
        if (job.kind === 'members') {
          const added = (await loadLibrary(options)).families.find((f) => f.record.family_id === familyId)?.record.members.filter((id) => !known.has(id)) ?? [];
          log('ok', added.length ? `新成员：${added.join('、')}` : '没有新成员');
        }
        targets = job.kind === 'fetch' ? [familyId] : result.fetched;
      }
      // 上次可能已经写入，分不出哪些是这次才有的
      if (resumed) targets = [familyId];
      enter('publish', { targets, familyId, interruptions: 0 });
    }
    if (step === 'publish') {
      if (written) {
        if (job.kind === 'fetch' || job.kind === 'upload') await registerNewFamilies(db, job.id, familiesOf(await loadLibrary(options), targets));
        await publish();
      }
      enter('pdf');
    }
    if (step === 'pdf') {
      await flush();
      const library = await loadLibrary(options);
      const family = library.families.find((f) => f.record.family_id === familyId);
      const onSaved = () => updateJob(db, job.id, { interruptions: 0 });
      try {
        // 一再在这一步中断的不再取，先把专利拆完
        if (job.interruptions >= 2 && job.step === 'pdf') log('warn', '接连中断，先不取 PDF，以后自动补上');
        // 手动抓取的，以前没有取到的也再试
        else if (family) {
          const notes = [...pdfNotes(await savePdfs({ ...options, jobId: job.id, alive, onSaved }, family, job.kind === 'fetch' || job.kind === 'upload'))];
          for (const [level, note] of notes) log(level, note);
          if (!notes.length) log('ok', '没有要补存的');
        }
      } catch (e) {
        // 只供阅读，出什么错都接着拆解
        alive();
        console.error(e);
        log('warn', `PDF 没有存完：${(e as Error).message}`);
      }
      alive();
      if (!targets.length || !waitingIn(library, targets, false).length) return { state: 'done' };
      enter('split');
    }
    if (step === 'split') {
      await flush();
      const result = await splitHeld({
        ...fetching.split!, db, root, jobId: job.id, onWrite,
        onResult: (docId, stored, problem) => {
          log(problem ? 'warn' : 'ok', `${docId}：${problem ?? '已处理'}`);
          // 跳过的不算进展，否则一直中断也停不下来
          if (stored) save(() => updateJob(db, job.id, { interruptions: 0 }));
        },
      }, alive, targets);
      alive();
      extracting ||= resumed || result.done.length > 0;
      const unfinished = result.skipped.length + result.unlabelled.length + result.left.length;
      if (result.error || unfinished) {
        const problem = `${unfinished ? `${unfinished} 件没有处理完` : '拆解没有完成'}${result.error ? `：${result.error}` : ''}`;
        // 拆好的已经生效，重试时接着拆其余的
        if (written) await publish();
        // 有一件始终拆不成的，也不耽误其余的提炼
        await extract(true);
        throw new StepFailed(problem);
      }
      enter('publish_split');
    }
    if (written) await publish();
    await extract();
    return { state: 'done' };
  };

  let result: Omit<JobResult, 'job'>;
  try {
    result = await run();
    await flush();
  } catch (e) {
    // 锁已断开的，别的进程可能已经接手，不再改动这个任务
    alive();
    if (!(e instanceof UserError || e instanceof StepFailed)) console.error(e);
    result = { state: 'failed', problem: (e as Error).message };
    log('bad', result.problem!);
    await writes;
  }
  alive();
  await endJob(db, job.id, result);
  return { job, ...result };
}

/** 处理一份文档、从一个家族提炼设计知识、归并一个品类的零件名称，或补抓一个家族的 PDF。不占抓取锁，只占着这个任务；写入时才等抓取锁，一直等不到的放回队列，抛出 BusyError */
async function runDocument(options: JobOptions, job: Job, alive: () => void): Promise<JobResult> {
  const { db, root } = options;
  let step = job.step;
  // 按先后写入，等写完再结束
  let writes: Promise<unknown> = Promise.resolve();
  const save = (work: () => Promise<unknown>) => { writes = writes.then(work); writes.catch(() => undefined); };
  const log = (level: LogLevel, message: string) => {
    const at = step;
    options.onLog?.(level, message, job);
    save(() => logJob(db, job.id, at, level, message));
  };
  let result: Omit<JobResult, 'job'>;
  try {
    const work = {
      db, root, jobId: job.id, split: options.split, alive, log,
      enter: (next: JobStep) => {
        step = next;
        save(() => updateJob(db, job.id, { step: next }));
      },
      progress: () => updateJob(db, job.id, { interruptions: 0 }),
      ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    };
    const note = job.kind === 'merge' ? await mergeParts(work, job.request).then(() => undefined) : job.kind === 'knowledge' ? await extractKnowledge(work, job.request)
      : job.kind === 'pdf' ? await fillPdfs(options, job, alive, log) : await processDocument({ ...work, pdf: options.pdf }, job);
    await writes;
    result = { state: 'done', ...(note ? { problem: note } : {}) };
    options.onPublish?.();
  } catch (e) {
    alive();
    if (e instanceof BusyError) {
      await writes;
      await requeueJob(db, job.id);
      throw e;
    }
    if (!(e instanceof UserError)) console.error(e);
    result = { state: 'failed', problem: (e as Error).message };
    log('bad', result.problem!);
    await writes;
  }
  alive();
  await endJob(db, job.id, result);
  return { job, ...result };
}

async function fillPdfs(options: JobOptions, job: Job, alive: () => void, log: (level: LogLevel, message: string) => void): Promise<string | undefined> {
  const family = (await loadLibrary(options)).families.find((f) => f.record.family_id === job.request);
  if (!family) return undefined;
  const result = await savePdfs({ ...options, jobId: job.id, alive, onSaved: () => updateJob(options.db, job.id, { interruptions: 0 }) }, family);
  for (const [level, note] of pdfNotes(result)) log(level, note);
  return result.failed.length ? `${result.failed.length} 件没有取到` : undefined;
}

/** 这些家族编号、专利编号或公开号属于哪些家族 */
export function familiesOf(library: Library, names: string[]): string[] {
  const named = new Set(names.flatMap((x) => [x, cleanNumber(x) ?? x]));
  return library.families.filter((f) => [f.record.family_id, ...f.patents.flatMap((p) => [p.record.doc_id, ...p.record.publications])].some((x) => named.has(x))).map((f) => f.record.family_id);
}

/** 从取到过原文的一件开始查找 */
function memberOf(library: Library, familyId: string): string | undefined {
  const patents = library.families.find((f) => f.record.family_id === familyId)?.patents.map((p) => p.record) ?? [];
  return (patents.find((r) => r.parse_state !== 'not_fetched') ?? patents[0])?.effective_publication;
}

/** 立即抓取。抢不到锁时抛出 BusyError，不留下任务 */
export async function fetchNow(options: JobOptions, input: string, place: { domain?: string; slots?: string[] }): Promise<JobResult> {
  const number = checkRequest(await loadLibrary(options), input, place);
  if (options.pretendMissing?.some((p) => (cleanNumber(p) ?? p) === number)) throw new UserError('输入的这一件取不到就列不出家族，请让其他成员取不到');
  return withRecords(options.db, async (alive) => runJob(options, await beginJob(options.db, 'fetch', number, place), alive));
}

/** 立即重试全库没取全的，不管有没有到时间；一个家族出错不影响其他家族 */
export async function retryNow(options: JobOptions): Promise<JobResult[]> {
  return withRecords(options.db, async (alive) => {
    const results: JobResult[] = [];
    for (const { family } of missingIn(await loadLibrary(options))) {
      results.push(await runJob({ ...options, retryAll: true }, await beginJob(options.db, 'retry', family.record.family_id), alive));
    }
    return results;
  });
}

/** 同时最多排几个家族补抓 PDF，免得占满任务列表 */
const PDF_QUEUE = 5;
/** 已入库的专利还没有 PDF 的，把家族排上队，排在别的任务后面。连不上网站时过一会儿再排 */
export async function enqueuePdfs(db: Db, root: string): Promise<void> {
  if (!(await sourcesReady(db)) || (await pdfSiteDown(db))) return;
  let room = PDF_QUEUE - (await countOpen(db, 'pdf'));
  if (room <= 0) return;
  const families: string[] = [];
  for (const family of (await loadLibrary({ db, root })).families) {
    if (!room) break;
    if (!(await awaitingPdf(db, root, family)).length) continue;
    families.push(family.record.family_id);
    room--;
  }
  await enqueueJobs(db, 'pdf', families, { reason: '有专利还没有 PDF', via: AUTO });
}

/** 把到时间该重试的家族排上队。现有记录不合格时抛错，不排队，免得一再失败 */
export async function enqueueRetries(db: Db, root: string): Promise<void> {
  const missing = missingIn(await loadLibrary({ db, root }));
  await prunePending(db, missing.flatMap((x) => x.wanted));
  const due = new Set(await duePublications(db, missing.flatMap((x) => x.wanted)));
  const families = missing.filter((x) => x.wanted.some((p) => due.has(p))).map((x) => x.family.record.family_id);
  if (!families.length || !(await sourcesReady(db))) return;
  await loadGood({ db, root });
  await enqueueJobs(db, 'retry', families, { reason: '有专利没有取全，到了重试时间', via: AUTO });
}

/** 把到时间的定期任务排上队。现有记录不合格时抛错，改好后再排 */
export const enqueueScheduled = (db: Db, root: string) => fireSchedules(db, async () => (await loadGood({ db, root })).families.map((f) => f.record.family_id));

const BACKGROUND: Record<BackgroundKind, (options: JobOptions) => Promise<unknown>> = {
  references: async ({ db, root, onPublish }) => { await registerUploads({ db, root }, onPublish); },
  retry: async ({ db, root }) => {
    await enqueueRetries(db, root);
    await enqueuePdfs(db, root);
  },
  schedule: ({ db, root }) => enqueueScheduled(db, root),
  library: ({ db, root }) => auditTables({ db, root }),
  knowledge: ({ db, root }) => enqueueChanged(db, root),
  terms: ({ db, root, split }) => enqueueMerges({ db, root, split }),
  backup: async ({ db, root, backup }) => { if (backup) await backupIfDue({ db, root, place: backup }); },
  backup_disk: async ({ root, backup }) => { if (backup) checkBackupDisk(root, backup); },
};
/** 做一项后台工作。出错时记下原因，列入待办，不影响其他任务；返回是否正常 */
export async function runBackground(options: JobOptions, kind: BackgroundKind): Promise<boolean> {
  try {
    await BACKGROUND[kind](options);
  } catch (e) {
    // 锁被占用时过几秒再来
    if (e instanceof BusyError) return true;
    if (await saveProblem(options.db, kind, (e as Error).message)) console.error(e instanceof UserError ? e.message : e);
    return false;
  }
  await clearProblem(options.db, kind);
  return true;
}

/** 运行下一个排队的任务；没有时返回 undefined。锁被占用时抛出 BusyError，过一会儿再来 */
export async function runNext(options: JobOptions): Promise<JobResult | undefined> {
  if (!(await hasOpenJobs(options.db))) return undefined;
  const claimed = await withRecords(options.db, async (alive) => {
    const job = await claimJob(options.db);
    if (!job || !['document', 'knowledge', 'pdf', 'merge'].includes(job.kind)) return { result: job && await runJob(options, job, alive) };
    // 让出抓取锁以前先占住这个任务，免得被当作中断
    return { job, held: await holdJob(options.db, job.id) };
  });
  if (!claimed.job) return claimed.result;
  try {
    return await runDocument(options, claimed.job, claimed.held.alive);
  } finally {
    await claimed.held.release();
  }
}
