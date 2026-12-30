// 任务的排队、进度和结果；定期任务和待办

import { type BackgroundKind, COVERAGE_NOTICE_DAYS, JOB_PAGE, type JobKind, type JobPage, type JobStep, type LogLevel, MODEL_STEPS, RECHECK, type ScheduleKind, type ScheduleUpdate } from '@mech-design/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, like, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { pendingChanges } from './changes.ts';
import { type Db, UserError } from './client.ts';
import { backgroundProblems, dataSources, ingestJobs, jobLogs, legalStatusChecks, modelSettings, modelSteps, schedules, uploadedFiles } from './collection-schema.ts';
import { getDocumentResult } from './documents.ts';
import { getExtractionResult, lastExtraction } from './extractions.ts';
import { readPage } from './pages.ts';
import { pdfStateOf, readPdfs } from './patent-pdfs.ts';
import { listFamilyPatents } from './portal.ts';
import { readReview } from './review.ts';
import { domainVocabularies, errorReports, patentCoverage, patentDocuments, patentRights } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

type Row = typeof ingestJobs.$inferSelect;
export type Job = Row & { /** 这个时间以后取到的原件直接用 */ since: Date };
const OPEN = sql`state in ('queued', 'running', 'failed')`;
const firstStep = (kind: JobKind): JobStep => (kind === 'status' ? 'check' : kind === 'split' ? 'split' : kind === 'label' ? 'place' : kind === 'document' ? 'extract' : kind === 'knowledge' ? 'knowledge' : kind === 'pdf' ? 'pdf' : 'fetch');
/** 重试没取全的须重新请求，只沿用本任务取过的；其余的一天内取过就不再请求。任务拖得再久，也不用七天以前的 */
const since = sql<Date>`greatest(now() - interval '7 days', case when kind = 'retry' then started_at else least(started_at, now() - interval '1 day') end)`.mapWith(ingestJobs.startedAt);

const fresh = (kind: JobKind, request: string, place: Row['place']) => ({ kind, request, place, familyId: ['fetch', 'upload', 'document', 'label'].includes(kind) ? null : request, step: firstStep(kind), targets: [], problem: null, finishedAt: null, interruptions: 0, startedAt: sql`now()` });
/** 排队。同一件事已在排队或运行的不重复；以前失败的从头再来，保留运行次数，好让上次没有拆完的接着拆；自动排队的不重开接连中断而停下的，那要由人决定 */
export async function enqueueJobs(db: Db | Tx, kind: JobKind, requests: string[], place: Row['place'] = {}): Promise<void> {
  for (const request of requests) {
    const values = { ...fresh(kind, request, place), state: 'queued' as const };
    await db.insert(ingestJobs).values(values).onConflictDoUpdate({ target: [ingestJobs.kind, ingestJobs.request], targetWhere: OPEN, set: values, setWhere: sql`${ingestJobs.state} = 'failed' and (${ingestJobs.kind} in ('fetch', 'upload', 'document') or ${ingestJobs.interruptions} < ${MAX_INTERRUPTIONS})` });
  }
}
/** 排队单个手动任务（抓取或上传）并返回任务编号；同公开号已在排队或运行的 upload 拒绝覆盖，旧失败的 upload 先关闭再新建独立任务 */
export async function enqueueManualJob(db: Db | Tx, kind: 'fetch' | 'upload', request: string, place: Row['place']): Promise<{ id: number; updatedPlace: boolean }> {
  if (kind === 'upload') {
    const [active] = await db
      .select({ id: ingestJobs.id })
      .from(ingestJobs)
      .where(and(eq(ingestJobs.kind, 'upload'), eq(ingestJobs.request, request), inArray(ingestJobs.state, ['queued', 'running'])));
    if (active) throw new UserError(`${request} 已在排队或处理中，请等它结束后再上传`);
    await db
      .update(ingestJobs)
      .set({ state: 'closed' })
      .where(and(eq(ingestJobs.kind, 'upload'), eq(ingestJobs.request, request), eq(ingestJobs.state, 'failed')));
    const [inserted] = await db
      .insert(ingestJobs)
      .values({ ...fresh('upload', request, place), state: 'queued' as const })
      .returning({ id: ingestJobs.id });
    return { id: inserted!.id, updatedPlace: true };
  }
  const same = and(eq(ingestJobs.kind, kind), eq(ingestJobs.request, request), OPEN);
  const values = { ...fresh(kind, request, place), state: 'queued' as const };
  await db.insert(ingestJobs).values(values).onConflictDoUpdate({
    target: [ingestJobs.kind, ingestJobs.request],
    targetWhere: OPEN,
    set: values,
    setWhere: sql`${ingestJobs.state} = 'failed'`,
  });
  let updatedPlace = true;
  if (Object.keys(place).length) {
    const { rowCount } = await db.update(ingestJobs).set({ place }).where(and(eq(ingestJobs.kind, 'fetch'), eq(ingestJobs.request, request), eq(ingestJobs.state, 'queued'), inArray(ingestJobs.step, ['fetch', 'place'])));
    updatedPlace = Boolean(rowCount) || (await db.$count(ingestJobs, and(eq(ingestJobs.kind, 'fetch'), eq(ingestJobs.request, request), inArray(ingestJobs.state, ['queued', 'running']), sql`${ingestJobs.place} = ${JSON.stringify(place)}::jsonb`))) > 0;
  }
  const [row] = await db.select({ id: ingestJobs.id }).from(ingestJobs).where(same);
  return { id: row!.id, updatedPlace };
}
/** 给手动抓取排队。已在排队的改用这次指明的品类和部位；已经取过、来不及改用的返回 false */
export async function enqueueFetch(db: Db, request: string, place: Row['place']): Promise<boolean> {
  return (await enqueueManualJob(db, 'fetch', request, place)).updatedPlace;
}

/** 平台负责人点名要做的：重试没取全的、重新拆解一件、补标一个品类，或从一个家族提炼设计知识。失败或接连中断而停下的重新开始；已在排队的沿用；正在运行的返回 false */
export async function requestJob(db: Db | Tx, kind: 'retry' | 'split' | 'label' | 'knowledge', request: string, familyId: string | null, targets: string[] = []): Promise<boolean> {
  const values = { ...fresh(kind, request, {}), familyId, targets, state: 'queued' as const };
  const [row] = await db.insert(ingestJobs).values(values).onConflictDoUpdate({
    target: [ingestJobs.kind, ingestJobs.request], targetWhere: OPEN, set: values, setWhere: sql`${ingestJobs.state} <> 'running'`,
  }).returning({ id: ingestJobs.id });
  return Boolean(row);
}

/** 立即开始一个任务。须占着抓取锁，这时不会有别的任务在运行 */
export async function beginJob(db: Db, kind: JobKind, request: string, place: Row['place'] = {}): Promise<Job> {
  const values = { ...fresh(kind, request, place), state: 'running' as const };
  const [{ id } = { id: 0 }] = await db.insert(ingestJobs).values({ ...values, runs: 1 }).onConflictDoUpdate({ target: [ingestJobs.kind, ingestJobs.request], targetWhere: OPEN, set: { ...values, runs: sql`${ingestJobs.runs} + 1` } }).returning({ id: ingestJobs.id });
  return readJob(db, id);
}
async function readJob(db: Db, id: number): Promise<Job> {
  const [row] = await db.select({ job: ingestJobs, since }).from(ingestJobs).where(eq(ingestJobs.id, id));
  return { ...row!.job, since: row!.since };
}

/** 有没有要做的：排队的，或看起来在运行、可能已经中断的 */
export const hasOpenJobs = async (db: Db) => (await db.$count(ingestJobs, inArray(ingestJobs.state, ['queued', 'running']))) > 0;
/** 这种任务有几个没做完的 */
export const countOpen = (db: Db, kind: JobKind) => db.$count(ingestJobs, and(eq(ingestJobs.kind, kind), inArray(ingestJobs.state, ['queued', 'running'])));
/** 有没有现在可以请求的数据源 */
export const sourcesReady = async (db: Db) => (await db.$count(dataSources, and(eq(dataSources.state, 'enabled'), sql`(${dataSources.pausedUntil} is null or ${dataSources.pausedUntil} <= now())`))) > 0;

/** 取下一个排队的，手动的在前。须占着抓取锁。数据源停用或暂停期间，自动任务的抓取先不开始 */
export async function claimJob(db: Db): Promise<Job | undefined> {
  const ready = await sourcesReady(db);
  const [next] = await db.select({ id: ingestJobs.id }).from(ingestJobs)
    // 出处还没有登记的文档，等后台登记好
    .where(and(eq(ingestJobs.state, 'queued'), sql`not (${ingestJobs.kind} = 'document' and exists (select 1 from uploaded_files u where u.ref_id = ${ingestJobs.request} and not u.registered))`, ready ? undefined : sql`(${ingestJobs.kind} in ('fetch', 'upload') or (${ingestJobs.kind} <> 'pdf' and ${ingestJobs.step} not in ('fetch', 'check')))`))
    .orderBy(sql`array_position(array['upload', 'fetch', 'document', 'split', 'label', 'retry', 'status', 'members', 'knowledge', 'pdf'], ${ingestJobs.kind})`, asc(ingestJobs.id)).limit(1);
  if (!next) return undefined;
  await db.update(ingestJobs).set({ state: 'running', runs: sql`${ingestJobs.runs} + 1`, problem: null, finishedAt: null }).where(eq(ingestJobs.id, next.id));
  return readJob(db, next.id);
}

export const updateJob = (db: Db, id: number, change: Partial<Pick<Row, 'step' | 'familyId' | 'targets' | 'interruptions'>>) => db.update(ingestJobs).set(change).where(eq(ingestJobs.id, id));
export const endJob = (db: Db, id: number, result: { state: 'done' | 'needs_slots' | 'failed'; problem?: string }) =>
  db.update(ingestJobs).set({ state: result.state, problem: result.problem ?? null, finishedAt: sql`now()` }).where(eq(ingestJobs.id, id));
export const logJob = (db: Db, jobId: number, step: JobStep, level: LogLevel, message: string) => db.insert(jobLogs).values({ jobId, step, level, message });

/** 接连这么多次没有进展就中断的，不再自动继续，免得反复花钱 */
const MAX_INTERRUPTIONS = 3;
/** 处理文档和提炼设计知识的任务调用模型时不占抓取锁，另占一把自己的锁，用任务编号区分；这是锁的类别 */
export const JOB_LOCK = 1_947_047;
const held = sql`exists (select 1 from pg_locks where locktype = 'advisory' and classid::bigint = ${JOB_LOCK}::bigint and objid::bigint = ${ingestJobs.id} and objsubid = 2 and granted and database = (select oid from pg_database where datname = current_database()))`;
/** 能拿到抓取锁，说明看起来在运行的都已中断，只有还占着自己那把锁的除外：放回队列，从中断的那一步继续 */
export const requeueInterrupted = (db: Db) =>
  db.update(ingestJobs).set({
    interruptions: sql`${ingestJobs.interruptions} + 1`,
    state: sql`case when ${ingestJobs.interruptions} + 1 >= ${MAX_INTERRUPTIONS} then 'failed' else 'queued' end`,
    problem: sql`case when ${ingestJobs.interruptions} + 1 >= ${MAX_INTERRUPTIONS} then ${`接连中断 ${MAX_INTERRUPTIONS} 次，已停下`} end`,
    finishedAt: sql`case when ${ingestJobs.interruptions} + 1 >= ${MAX_INTERRUPTIONS} then now() end`,
  }).where(and(eq(ingestJobs.state, 'running'), sql`not ${held}`));
/** 写入时一直轮不到，放回队列，不算中断 */
export const requeueJob = (db: Db, id: number) => db.update(ingestJobs).set({ state: 'queued' }).where(and(eq(ingestJobs.id, id), eq(ingestJobs.state, 'running')));

const summary = {
  id: ingestJobs.id, kind: ingestJobs.kind, request: ingestJobs.request, state: ingestJobs.state, step: ingestJobs.step, familyId: ingestJobs.familyId, problem: ingestJobs.problem,
  startedAt: ingestJobs.startedAt, finishedAt: ingestJobs.finishedAt,
  /** 任务记的是家族或专利编号的，另给出一个专利号 */
  publication: sql<string | null>`case when ${ingestJobs.kind} not in ('fetch', 'upload', 'document', 'label') then (select p.effective_publication from patent_documents p where p.doc_id = ${ingestJobs.request} or p.family_id = ${ingestJobs.request} order by p.parse_state = 'elements_done' desc, p.country, p.doc_id limit 1) end`,
  /** 还没有入库的没有名称；补标部位的为品类名称 */
  title: sql<string | null>`case when ${ingestJobs.kind} = 'document' then (select u.title from uploaded_files u where u.ref_id = ${ingestJobs.request}) when ${ingestJobs.kind} = 'label' then (select v.name from domain_vocabularies v where v.domain_id = ${ingestJobs.request}) else (select d.title from patent_documents d where d.family_id = ingest_jobs.family_id limit 1) end`,
};
/** 所属的品类；上传的看文件，补标部位的看任务，其余的看家族入了哪几个品类，还没有入库的看指明的品类 */
const domains = sql<string[]>`case when ${ingestJobs.kind} = 'label' then jsonb_build_array(${ingestJobs.request})
  when ${ingestJobs.kind} = 'document' then (select jsonb_agg(u.domain_id) from uploaded_files u where u.ref_id = ${ingestJobs.request})
  else coalesce((select jsonb_agg(distinct k) from patent_documents p, jsonb_object_keys(p.domain_slots) k where p.family_id = ${ingestJobs.familyId}), case when ${ingestJobs.place} ->> 'domain' is null then null else jsonb_build_array(${ingestJobs.place} ->> 'domain') end) end`;
const listed = { ...summary, domains: sql<string[]>`coalesce(${domains}, '[]'::jsonb)` };
/** 专利发布以后接着提炼设计知识的 */
const EXTRACTS: JobKind[] = ['fetch', 'upload', 'retry', 'members', 'split'];
/** 没做完的在前，其余按时间 */
export const listJobs = (db: Db, kinds: JobKind[] = [], page?: string) => {
  const asked = kinds.length ? inArray(ingestJobs.kind, kinds) : undefined;
  return readPage(db, page, (tx) => tx.$count(ingestJobs, asked), (tx, limit, offset) => tx.select(listed).from(ingestJobs).where(asked)
    .orderBy(sql`array_position(array['running', 'queued'], ${ingestJobs.state}) nulls last`, sql`coalesce(${ingestJobs.finishedAt}, ${ingestJobs.startedAt}) desc`, desc(ingestJobs.id)).limit(limit).offset(offset));
};

/** 各件的 PDF 存下了没有；还没有取过的为空 */
async function withPdf<T extends { publication: string }>(db: Db, patents: T[]) {
  const rows = await readPdfs(db, patents.map((p) => p.publication));
  return patents.map((p) => ({ ...p, pdf: pdfStateOf(rows.get(p.publication)) }));
}

const MANUAL: JobKind[] = ['fetch', 'upload'];
/** 同一件事的全部任务，新的在前：专利按家族，连同还没有认出家族就停下的，那些按公开号认；文档和补标部位的按文件和品类。steps 是有过记录的步骤 */
async function relatedJobs(db: Db, { kind, request, familyId }: Pick<Row, 'kind' | 'request' | 'familyId'>) {
  const manual = MANUAL.includes(kind);
  const [known] = familyId || !manual ? [] : (await db.execute<{ family: string }>(sql`
    select family_id as family from (
      select 1 as rank, family_id from patent_documents where publications ? ${request} or effective_publication = ${request}
      union all select 2, family_id from unplaced_families where publications ? ${request} or request = ${request}
      union all select 3, family_id from ingest_jobs where kind in ('fetch', 'upload') and request = ${request} and family_id is not null
    ) f order by rank, family_id limit 1`)).rows;
  const family = familyId ?? known?.family;
  /** 这个家族的各个公开号，和指明过它的抓取 */
  const asked = sql`(select jsonb_array_elements_text(publications) from patent_documents where family_id = ${family ?? ''}
    union select effective_publication from patent_documents where family_id = ${family ?? ''}
    union select jsonb_array_elements_text(publications) from unplaced_families where family_id = ${family ?? ''}
    union select request from unplaced_families where family_id = ${family ?? ''}
    union select request from ingest_jobs where kind in ('fetch', 'upload') and family_id = ${family ?? ''})`;
  return db.select({
    id: ingestJobs.id, kind: ingestJobs.kind, state: ingestJobs.state, step: ingestJobs.step, startedAt: ingestJobs.startedAt, finishedAt: ingestJobs.finishedAt,
    steps: sql<JobStep[]>`(select coalesce(jsonb_agg(distinct l.step), '[]'::jsonb) from job_logs l where l.job_id = ingest_jobs.id)`,
  }).from(ingestJobs)
    .where(family ? or(eq(ingestJobs.familyId, family), and(isNull(ingestJobs.familyId), inArray(ingestJobs.kind, MANUAL), sql`${ingestJobs.request} in ${asked}`)) : and(manual ? inArray(ingestJobs.kind, MANUAL) : eq(ingestJobs.kind, kind), eq(ingestJobs.request, request)))
    .orderBy(desc(ingestJobs.id));
}

/** 没有这个任务时返回 null */
export async function getJob(db: Db, id: number) {
  const [found] = await db.select({ ...summary, uploadId: sql<number | null>`(${ingestJobs.place} ->> 'uploadId')::int` }).from(ingestJobs).where(eq(ingestJobs.id, id));
  if (!found) return null;
  const { uploadId, ...job } = found;
  const [file] = JOB_PAGE[job.kind] !== 'upload' ? [] : await db.select({
    id: uploadedFiles.id, fileName: uploadedFiles.fileName, kind: uploadedFiles.kind, title: uploadedFiles.title, authorOrPublisher: uploadedFiles.authorOrPublisher, edition: uploadedFiles.edition, url: uploadedFiles.url,
    uploadedAt: uploadedFiles.uploadedAt,
  }).from(uploadedFiles).where(uploadId === null ? eq(uploadedFiles.refId, job.request) : eq(uploadedFiles.id, uploadId));
  const logs = await db.select({ id: jobLogs.id, step: jobLogs.step, level: jobLogs.level, message: jobLogs.message, loggedAt: jobLogs.loggedAt }).from(jobLogs).where(eq(jobLogs.jobId, id)).orderBy(asc(jobLogs.id));
  return {
    ...job, logs, file: file ?? null, related: await relatedJobs(db, job),
    /** 已经入库的整个家族；提炼设计知识和补标部位的不列 */
    patents: job.familyId && !['knowledge', 'label'].includes(job.kind) ? await withPdf(db, await listFamilyPatents(db, job.familyId)) : [],
    document: job.kind === 'document' ? await getDocumentResult(db, job.request) : null,
    /** 从这个家族提炼的设计知识 */
    extraction: job.kind === 'knowledge' ? await getExtractionResult(db, job.request) : job.familyId && EXTRACTS.includes(job.kind) ? await getExtractionResult(db, job.familyId) : null,
    /** 专利发布以后接着提炼设计知识的任务 */
    knowledge: job.familyId && EXTRACTS.includes(job.kind) ? await lastExtraction(db, job.familyId) : null,
  };
}

/** 各菜单旁的数字：失败的任务归到所属的页 */
export const countBadges = (db: Db) =>
  snapshot(db, async (tx) => {
    const failed = await tx.select({ kind: ingestJobs.kind, n: sql<number>`count(*)::int` }).from(ingestJobs).where(eq(ingestJobs.state, 'failed')).groupBy(ingestJobs.kind);
    const lost = (page: JobPage) => failed.filter((f) => JOB_PAGE[f.kind] === page).reduce((n, f) => n + f.n, 0);
    const { missing, kinds, split, slots, labels, conclusions } = await readReview(tx);
    return {
      fetch: lost('fetch'), upload: lost('upload'),
      review: lost('review') + missing.length + kinds.length + split.length + slots.length + conclusions.length + labels.reduce((n, l) => n + l.families.length, 0),
      reports: await tx.$count(errorReports, eq(errorReports.status, 'open')), publish: (await pendingChanges(tx)).length,
    };
  });

async function changeFailed(db: Db | Tx, id: number, set: Partial<Row>): Promise<Record<string, never> | null> {
  const { rowCount } = await db.update(ingestJobs).set(set).where(and(eq(ingestJobs.id, id), eq(ingestJobs.state, 'failed')));
  if (rowCount) return {};
  if (!(await db.$count(ingestJobs, eq(ingestJobs.id, id)))) return null;
  throw new UserError('这个任务的状态已经变了，请刷新页面');
}
/** 从出错的那一步再来 */
export const retryJob = (db: Db, id: number) => changeFailed(db, id, { state: 'queued', problem: null, interruptions: 0, finishedAt: null });
export const closeJob = (db: Db, id: number) => changeFailed(db, id, { state: 'closed' });

export const clearProblem = (db: Db, kind: BackgroundKind) => db.delete(backgroundProblems).where(eq(backgroundProblems.kind, kind));
/** 与上次的原因不同时返回 true */
export async function saveProblem(db: Db, kind: BackgroundKind, message: string): Promise<boolean> {
  const { rowCount } = await db.insert(backgroundProblems).values({ kind, message }).onConflictDoUpdate({ target: backgroundProblems.kind, set: { message }, setWhere: sql`${backgroundProblems.message} is distinct from ${message}` });
  return Boolean(rowCount);
}

const scheduleView = { kind: schedules.kind, days: schedules.days, enabled: schedules.enabled, nextRunAt: schedules.nextRunAt, revision: schedules.revision };
export const listSchedules = (db: Db) => db.select(scheduleView).from(schedules).orderBy(desc(schedules.kind));

/** 改了间隔或重新启用后，从现在起算 */
export async function updateSchedule(db: Db, kind: ScheduleKind, { revision, settings: { days, enabled } }: ScheduleUpdate) {
  const [row] = await db.update(schedules).set({
    days, enabled, revision: sql`${schedules.revision} + 1`,
    nextRunAt: sql`case when ${schedules.days} = ${days} and ${schedules.enabled} then ${schedules.nextRunAt} else now() + ${days} * interval '1 day' end`,
  }).where(and(eq(schedules.kind, kind), eq(schedules.revision, revision))).returning(scheduleView);
  if (!row) throw new UserError('已在别处改过，没有保存。请关闭后重新打开再改');
  return row;
}
export async function runScheduleNow(db: Db, kind: ScheduleKind) {
  const { rowCount } = await db.update(schedules).set({ nextRunAt: sql`now()` }).where(and(eq(schedules.kind, kind), eq(schedules.enabled, true)));
  if (!rowCount) throw new UserError('这项定期任务已停用，请先启用');
  return {};
}

/** 到时间的定期任务，给每个家族排一个任务。停机期间错过的只补一次；数据源停用或暂停时先不排，等恢复 */
export async function fireSchedules(db: Db, familiesOf: () => Promise<string[]>): Promise<void> {
  const due = and(eq(schedules.enabled, true), lte(schedules.nextRunAt, sql`now()`));
  if (!(await db.$count(schedules, due)) || !(await sourcesReady(db))) return;
  const families = await familiesOf();
  await db.transaction(async (tx) => {
    const fired = await tx.update(schedules).set({ nextRunAt: sql`now() + ${schedules.days} * interval '1 day'` }).where(due).returning({ kind: schedules.kind });
    for (const { kind } of fired) await enqueueJobs(tx, kind, families);
  });
}

/** change 为空表示与记录一致；first 只在第一次写入，或人工查册后改为当时的状态 */
export async function saveStatusCheck(db: Db, docId: string, { first, latest, changedFrom, on }: { first: string; latest: string; changedFrom: string | null; on: string }): Promise<void> {
  const values = { first, latest, changedFrom, checkedAt: sql`now()` };
  await db.insert(legalStatusChecks).values({ docId, ...values, changedOn: changedFrom === null ? null : on }).onConflictDoUpdate({
    target: legalStatusChecks.docId,
    set: { ...values, changedOn: changedFrom === null ? null : sql`case when ${legalStatusChecks.latest} = ${latest} then coalesce(${legalStatusChecks.changedOn}, ${on}::date) else ${on}::date end` },
  });
}
export const readStatusCheck = async (db: Db, docId: string) => (await db.select().from(legalStatusChecks).where(eq(legalStatusChecks.docId, docId)))[0];

/** 需要平台负责人处理的。外观设计不筛查，不列入待查册；采集记录每次现算，过期的也列出 */
export const getTodo = (db: Db, on: string) =>
  snapshot(db, async (tx) => {
    const background = await tx.select({ kind: backgroundProblems.kind, message: sql<string>`${backgroundProblems.message}` }).from(backgroundProblems).where(isNotNull(backgroundProblems.message)).orderBy(asc(backgroundProblems.kind));
    const jobs = await tx.select(summary).from(ingestJobs).where(eq(ingestJobs.state, 'failed')).orderBy(desc(ingestJobs.finishedAt));
    const checkedSince = tx.select({ docId: patentRights.docId }).from(patentRights).innerJoin(legalStatusChecks, eq(legalStatusChecks.docId, patentRights.docId))
      .groupBy(patentRights.docId).having(sql`bool_and(${patentRights.officialRegisterVerified} and ${patentRights.checkedOn} >= ${legalStatusChecks.changedOn})`);
    const statuses = await tx.select({
      docId: legalStatusChecks.docId, publication: patentDocuments.effectivePublication, country: patentDocuments.country, title: patentDocuments.title,
      from: sql<string>`${legalStatusChecks.changedFrom}`, to: legalStatusChecks.latest, changedOn: sql<string>`${legalStatusChecks.changedOn}`,
    }).from(legalStatusChecks).innerJoin(patentDocuments, eq(patentDocuments.docId, legalStatusChecks.docId))
      .where(and(isNotNull(legalStatusChecks.changedFrom), ne(patentDocuments.patentRightType, 'design'), notInArray(legalStatusChecks.docId, checkedSince))).orderBy(desc(legalStatusChecks.changedOn), asc(legalStatusChecks.docId));
    const rechecks = await tx.select({
      docId: patentRights.docId, publication: patentDocuments.effectivePublication, country: patentDocuments.country, title: patentDocuments.title,
      countries: sql<string[]>`array_agg(${patentRights.country} order by ${patentRights.country})`,
    }).from(patentRights).innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
      .where(and(like(patentRights.note, `%${RECHECK}`), ne(patentDocuments.patentRightType, 'design'))).groupBy(patentRights.docId, patentDocuments.docId).orderBy(asc(patentRights.docId));
    const coverage = await tx.select({ domain: patentCoverage.domainId, country: patentCoverage.country, slot: patentCoverage.componentSlot, validUntil: patentCoverage.validUntil }).from(patentCoverage)
      .where(sql`${patentCoverage.validUntil} <= ${on}::date + ${COVERAGE_NOTICE_DAYS}::int`).orderBy(asc(patentCoverage.validUntil), asc(patentCoverage.domainId), asc(patentCoverage.country), asc(patentCoverage.componentSlot));
    const { missing, kinds, split, slots, labels, conclusions } = await readReview(tx);
    const one = (kind: string, id: string | number, p: { country: string; publication: string; title: string }, reason: string) => ({ key: `${kind}-${id}`, country: p.country as string | null, name: `${p.publication} ${p.title}`, reason });
    const review = [
      ...missing.map((p) => one('missing', p.docId, p, p.reason)),
      ...kinds.map((p) => one('kinds', p.docId, p, `权利要求 ${p.claims.map((c) => c.claimNo).join('、')} 的类型待确认`)),
      ...split.map((p) => one('split', p.docId, p, p.splitProblem ?? '还没有拆解')),
      ...slots.map((u) => ({ key: `slots-${u.familyId}`, country: null, name: `${u.request} ${u.title}`, reason: u.reason })),
      ...conclusions.map((c) => ({ key: `conclusion-${c.id}`, country: null, name: c.title, reason: c.reason })),
      ...labels.flatMap((l) => l.families.map((f) => ({ key: `label-${l.domain}-${f.familyId}`, country: null, name: f.title, reason: `还没有标注：${f.slots.join('、')}` }))),
    ];
    const changes = (await pendingChanges(tx)).map(({ id, kind, target, title }) => ({ id, kind, target, title }));
    const handled = changes.filter((c) => c.kind === 'term').map((c) => c.target);
    const terms = (await tx.select().from(domainVocabularies).orderBy(asc(domainVocabularies.domainId))).flatMap((v) => {
      const names = v.structureTerms.filter((t) => t.candidate && !handled.includes(t.id)).map((t) => t.name);
      return names.length ? [{ domain: v.domainId, names }] : [];
    });
    const reports = await tx.select({ id: errorReports.id, targetId: errorReports.targetId, description: errorReports.description, reportedBy: errorReports.reportedBy, reportedOn: errorReports.reportedOn }).from(errorReports).where(eq(errorReports.status, 'open')).orderBy(desc(errorReports.id));
    const chosen = (await tx.select({ step: modelSteps.step }).from(modelSteps)).map((s) => s.step);
    const models = { none: !(await tx.$count(modelSettings)), steps: MODEL_STEPS.filter((s) => !chosen.includes(s)) };
    return { background, jobs, review, terms, statuses: statuses.filter((s) => !rechecks.some((r) => r.docId === s.docId)), rechecks, coverage, reports, changes, models };
  });
