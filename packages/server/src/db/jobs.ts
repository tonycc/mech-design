// 任务的排队、进度和结果；定期任务和待办

import { type BackgroundKind, COMMAND, COVERAGE_NOTICE_DAYS, FETCH_RESULT, JOB_PAGE, type JobKind, type JobOrigin, type JobPage, type JobState, type JobStep, type PatentJobState, type ShownStep, type LogLevel, MODEL_STEPS, RECHECK, type ScheduleKind, type ScheduleUpdate } from '@mech-design/shared';
import { and, asc, desc, eq, inArray, isNotNull, like, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { pendingChanges } from './changes.ts';
import { type Db, UserError } from './client.ts';
import { backgroundProblems, dataSources, ingestJobs, jobLogs, legalStatusChecks, modelSettings, modelSteps, schedules, uploadedFiles } from './collection-schema.ts';
import { getDocumentResult } from './documents.ts';
import { getExtractionResult } from './extractions.ts';
import { readPage } from './pages.ts';
import { pdfStateOf, readPdfs } from './patent-pdfs.ts';
import { listFamilyPatents } from './portal.ts';
import { readReview } from './review.ts';
import { errorReports, patentCoverage, patentDocuments, patentRights } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

type Row = typeof ingestJobs.$inferSelect;
export type Job = Row & { /** 这个时间以后取到的原件直接用 */ since: Date };
const OPEN = sql`state in ('queued', 'running', 'failed')`;
const firstStep = (kind: JobKind): JobStep => (kind === 'status' ? 'check' : kind === 'split' ? 'split' : kind === 'label' ? 'place' : kind === 'document' ? 'extract' : kind === 'knowledge' ? 'knowledge' : kind === 'pdf' ? 'pdf' : kind === 'merge' ? 'merge' : 'fetch');
/** 重试没取全的须重新请求，只沿用本任务取过的；其余的一天内取过就不再请求。任务拖得再久，也不用七天以前的 */
const since = sql<Date>`greatest(now() - interval '7 days', case when kind = 'retry' then started_at else least(started_at, now() - interval '1 day') end)`.mapWith(ingestJobs.startedAt);

const fresh = (kind: JobKind, request: string, place: Row['place'], origin: JobOrigin | null, parentId: number | null = null) => ({ kind, request, place, origin, parentId, familyId: ['fetch', 'upload', 'document', 'label', 'merge'].includes(kind) ? null : request, step: firstStep(kind), targets: [], problem: null, finishedAt: null, interruptions: 0, startedAt: sql`now()` });
/** 排队。同一件事已在排队或运行的不重复；以前失败的从头再来，保留运行次数，好让上次没有拆完的接着拆；自动排队的不重开接连中断而停下的，那要由人决定 */
export async function enqueueJobs(db: Db | Tx, kind: JobKind, requests: string[], origin: JobOrigin | null = null, { place = {}, parentId = null }: { place?: Row['place']; parentId?: number | null } = {}): Promise<void> {
  for (const request of requests) {
    const values = { ...fresh(kind, request, place, origin, parentId), state: 'queued' as const };
    await db.insert(ingestJobs).values(values).onConflictDoUpdate({ target: [ingestJobs.kind, ingestJobs.request], targetWhere: OPEN, set: values, setWhere: sql`${ingestJobs.state} = 'failed' and (${ingestJobs.kind} in ('fetch', 'upload', 'document') or ${ingestJobs.interruptions} < ${MAX_INTERRUPTIONS})` });
  }
}
/** 库里已经有的，或以前抓取过的，算再次抓取 */
async function fetchReason(db: Db | Tx, request: string): Promise<string> {
  const known = await db.$count(patentDocuments, sql`${patentDocuments.publications} ? ${request} or ${patentDocuments.effectivePublication} = ${request}`)
    || await db.$count(ingestJobs, and(inArray(ingestJobs.kind, ['fetch', 'upload']), eq(ingestJobs.request, request)));
  return known ? '再次抓取' : '首次抓取';
}
/** 排队单个手动任务（抓取或上传）并返回任务编号；同公开号已在排队或运行的 upload 拒绝覆盖，旧失败的 upload 先关闭再新建独立任务 */
export async function enqueueManualJob(db: Db | Tx, kind: 'fetch' | 'upload', request: string, place: Row['place'], from: Omit<JobOrigin, 'reason'> & { reason?: string }): Promise<{ id: number; updatedPlace: boolean }> {
  const origin = { ...from, reason: from.reason ?? (kind === 'upload' ? '上传了专利原件' : await fetchReason(db, request)) };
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
      .values({ ...fresh('upload', request, place, origin), state: 'queued' as const })
      .returning({ id: ingestJobs.id });
    return { id: inserted!.id, updatedPlace: true };
  }
  const same = and(eq(ingestJobs.kind, kind), eq(ingestJobs.request, request), OPEN);
  const values = { ...fresh(kind, request, place, origin), state: 'queued' as const };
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
export async function enqueueFetch(db: Db, request: string, place: Row['place'], from: Omit<JobOrigin, 'reason'> = { via: COMMAND }): Promise<boolean> {
  return (await enqueueManualJob(db, 'fetch', request, place, from)).updatedPlace;
}

/** 平台负责人点名要做的：重试没取全的、重新拆解一件、补标一个品类，或从一个家族提炼设计知识。失败或接连中断而停下的重新开始；已在排队的沿用；正在运行的返回 false */
export async function requestJob(db: Db | Tx, kind: 'retry' | 'split' | 'label' | 'knowledge', request: string, familyId: string | null, origin: JobOrigin, targets: string[] = []): Promise<boolean> {
  const values = { ...fresh(kind, request, {}, origin), familyId, targets, state: 'queued' as const };
  const [row] = await db.insert(ingestJobs).values(values).onConflictDoUpdate({
    target: [ingestJobs.kind, ingestJobs.request], targetWhere: OPEN,
    // 已在排队的，仍是原来发起的那一次
    set: { ...values, origin: sql`case when ${ingestJobs.state} = 'queued' then ${ingestJobs.origin} else excluded.origin end`, parentId: sql`case when ${ingestJobs.state} = 'queued' then ${ingestJobs.parentId} end` },
    setWhere: sql`${ingestJobs.state} <> 'running'`,
  }).returning({ id: ingestJobs.id });
  return Boolean(row);
}

/** 立即开始一个任务。须占着抓取锁，这时不会有别的任务在运行 */
export async function beginJob(db: Db, kind: 'fetch' | 'retry', request: string, place: Row['place'] = {}): Promise<Job> {
  const origin = { reason: kind === 'fetch' ? await fetchReason(db, request) : '重试没有取全的', via: COMMAND };
  const values = { ...fresh(kind, request, place, origin), state: 'running' as const };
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

/** 数据源停用或暂停时，还能开始的 */
const startable = (ready: boolean) => (ready ? undefined : sql`(${ingestJobs.kind} in ('fetch', 'upload') or (${ingestJobs.kind} <> 'pdf' and ${ingestJobs.step} not in ('fetch', 'check')))`);
/** 这几种任务有没有正在做的，或排着、现在能开始的 */
export const hasStartable = async (db: Db, kinds: JobKind[]) =>
  (await db.$count(ingestJobs, and(inArray(ingestJobs.kind, kinds), or(eq(ingestJobs.state, 'running'), and(eq(ingestJobs.state, 'queued'), startable(await sourcesReady(db))))))) > 0;

/** 取下一个排队的，手动的在前。须占着抓取锁。数据源停用或暂停期间，自动任务的抓取先不开始 */
export async function claimJob(db: Db): Promise<Job | undefined> {
  const ready = await sourcesReady(db);
  const [next] = await db.select({ id: ingestJobs.id }).from(ingestJobs)
    // 出处还没有登记的文档，等后台登记好
    .where(and(eq(ingestJobs.state, 'queued'), sql`not (${ingestJobs.kind} = 'document' and exists (select 1 from uploaded_files u where u.ref_id = ${ingestJobs.request} and not u.registered))`, startable(ready)))
    .orderBy(sql`array_position(array['upload', 'fetch', 'document', 'split', 'label', 'retry', 'status', 'members', 'merge', 'knowledge', 'pdf'], ${ingestJobs.kind})`, asc(ingestJobs.id)).limit(1);
  if (!next) return undefined;
  await db.update(ingestJobs).set({ state: 'running', runs: sql`${ingestJobs.runs} + 1`, problem: null, finishedAt: null }).where(eq(ingestJobs.id, next.id));
  return readJob(db, next.id);
}

export const updateJob = (db: Db, id: number, change: Partial<Pick<Row, 'step' | 'familyId' | 'targets' | 'interruptions'>>) => db.update(ingestJobs).set(change).where(eq(ingestJobs.id, id));
export const endJob = (db: Db, id: number, result: { state: 'done' | 'needs_slots' | 'failed'; problem?: string }) =>
  db.update(ingestJobs).set({ state: result.state, problem: result.problem ?? null, finishedAt: sql`now()` }).where(eq(ingestJobs.id, id));
export const logJob = (db: Db, jobId: number, step: JobStep, level: LogLevel, message: string) => db.insert(jobLogs).values({ jobId, step, level, message });

/** 接连这么多次没有进展就中断的，不再自动继续，免得反复花钱 */
export const MAX_INTERRUPTIONS = 3;
/** 处理文档、提炼设计知识和归并名称的任务调用模型时不占抓取锁，另占一把自己的锁，用任务编号区分；这是锁的类别 */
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
  publication: sql<string | null>`case when ${ingestJobs.kind} not in ('fetch', 'upload', 'document', 'label', 'merge') then (select p.effective_publication from patent_documents p where p.doc_id = ${ingestJobs.request} or p.family_id = ${ingestJobs.request} order by p.parse_state = 'elements_done' desc, p.country, p.doc_id limit 1) end`,
  /** 还没有入库的没有名称；补标部位的为品类名称 */
  title: sql<string | null>`case when ${ingestJobs.kind} = 'document' then (select u.title from uploaded_files u where u.ref_id = ${ingestJobs.request}) when ${ingestJobs.kind} in ('label', 'merge') then (select v.name from domain_vocabularies v where v.domain_id = ${ingestJobs.request}) else (select d.title from patent_documents d where d.family_id = ingest_jobs.family_id limit 1) end`,
};
/** 所属的品类；上传的看文件，补标部位的看任务，其余的看家族入了哪几个品类，还没有入库的看指明的品类 */
const domains = sql<string[]>`case when ${ingestJobs.kind} in ('label', 'merge') then jsonb_build_array(${ingestJobs.request})
  when ${ingestJobs.kind} = 'document' then (select jsonb_agg(u.domain_id) from uploaded_files u where u.ref_id = ${ingestJobs.request})
  else coalesce((select jsonb_agg(distinct k) from patent_documents p, jsonb_object_keys(p.domain_slots) k where p.family_id = ${ingestJobs.familyId}), case when ${ingestJobs.place} ->> 'domain' is null then null else jsonb_build_array(${ingestJobs.place} ->> 'domain') end) end`;
const listed = { ...summary, domains: sql<string[]>`coalesce(${domains}, '[]'::jsonb)` };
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

/** 由哪几步组成、停在哪里，连同接着做的提炼 */
export interface Task {
  id: number; kind: JobKind; request: string; state: JobState; step: ShownStep; problem: string | null; startedAt: Date; finishedAt: Date | null;
  /** 重试或关闭时用的编号：停在提炼的，是提炼那个任务 */
  actId: number;
  /** 开始记录以前的为空 */
  origin: JobOrigin | null;
  /** 接着做的提炼；没有做过的为空 */
  distil: JobState | null;
  /** 有过记录的步骤 */
  steps: ShownStep[];
  /** 做完了，却一件正文也没有取到；这个家族别的抓取也没有取到过，库里现在也没有 */
  textless: boolean;
  /** 发起时已经指定部位 */
  slotted: boolean;
  /** 这个家族登记过要提炼 */
  registered: boolean;
  /** 另有单独的提炼任务 */
  apart: boolean;
  /** 库里有已经拆成的、有以前没有拆成的 */
  hasSplit: boolean;
  unsplit: boolean;
  /** 文档里有扫描页 */
  scanned: boolean;
}
/** 抓取的记录里有没有这样的结果 */
const fetchedAs = (job: 'j' | 'g', ...results: string[]) => sql`exists (select 1 from job_logs l where l.job_id = ${sql.raw(job)}.id and l.step = 'fetch' and (${sql.join(results.map((r) => sql`l.message like ${`%：${r}%`}`), sql` or `)}))`;
const GOT = [FETCH_RESULT.complete, FETCH_RESULT.no_description];
const textless = sql`(case when j.state = 'done' and j.kind in ('fetch', 'upload', 'retry', 'members')
  and ${fetchedAs('j', FETCH_RESULT.not_fetched, FETCH_RESULT.failed)} and not ${fetchedAs('j', ...GOT)}
  and not exists (select 1 from patent_documents p where p.family_id = j.family_id and p.parse_state not in ('not_fetched', 'failed'))
  then not exists (select 1 from ingest_jobs g where g.family_id = j.family_id and g.id <> j.id and ${fetchedAs('g', ...GOT)}) else false end)`;
/** 抓取重新开始以后才排上的提炼，才算在它名下 */
const isPart = sql`exists (select 1 from ingest_jobs p where p.id = j.parent_id and j.started_at >= p.started_at)`;
/** 各个任务，提炼并入所属的抓取或上传。自己做完或关闭了的，再看提炼做得怎样 */
const tasks = sql`(select j.id, j.kind, j.request, j.family_id, j.place, j.origin, j.started_at, c.state as distil, ${textless} as textless,
    case when t.late then c.state else j.state end as state, case when t.late then 'distil' else j.step end as step,
    case when t.late then c.problem else coalesce(j.problem, case when c.state <> 'closed' then c.problem end) end as problem,
    case when t.late or (j.state = 'done' and c.id is not null) then c.finished_at else j.finished_at end as finished_at, case when t.late then c.id else j.id end as act_id
  from ingest_jobs j
  left join lateral (select * from ingest_jobs c where c.parent_id = j.id and c.started_at >= j.started_at order by c.id desc limit 1) c on true
  cross join lateral (select j.state in ('done', 'closed') and coalesce(c.state in ('queued', 'running', 'failed'), false) as late) t
  where not ${isPart})`;
/** 每个任务做的是哪一件：专利按家族，还没有认出家族的按公开号认；文档按文件，补标部位和归并名称的按品类 */
const keyed = sql`numbers as (
    select distinct on (number) number, family_id from (
      select 1 as rank, n as number, family_id from patent_documents, jsonb_array_elements_text(publications) n
      union all select 1, effective_publication, family_id from patent_documents
      union all select 2, n, family_id from unplaced_families, jsonb_array_elements_text(publications) n
      union all select 2, request, family_id from unplaced_families
      union all select 3, request, family_id from ingest_jobs where kind in ('fetch', 'upload') and family_id is not null
    ) f order by number, rank, family_id),
  keyed as (select t.*, case when t.kind in ('document', 'label', 'merge') then t.kind || ':' || t.request else coalesce(t.family_id, n.family_id, t.request) end as key
    from ${tasks} t left join numbers n on t.family_id is null and t.kind in ('fetch', 'upload') and n.number = t.request)`;
/** 失败以后，同一种任务又做成过的，不再算没有解决；重新拆解按单件排，要看同一件 */
const unsolved = sql`(k.state = 'failed' and not exists (select 1 from keyed d where d.key = k.key and d.finished_at > k.finished_at
  and case when k.step = 'distil' or k.kind = 'knowledge' then (d.kind = 'knowledge' and d.state = 'done') or d.distil = 'done' else d.kind = k.kind and d.state = 'done' and (k.kind <> 'split' or d.request = k.request) end))`;
/** 一件专利的几个任务里先看哪一个：正在做的，其次是没有解决的失败，再次是最近一次 */
const headFirst = sql`case when k.state = 'running' then 0 when k.state = 'queued' then 1 when ${unsolved} then 2 else 3 end, coalesce(k.finished_at, k.started_at) desc, k.id desc`;
type TaskRow = { id: number; kind: JobKind; request: string; state: JobState; step: ShownStep; problem: string | null; started_at: string; finished_at: string | null; act_id: number; textless: boolean };
const taskOf = (r: TaskRow) => ({ id: r.id, kind: r.kind, request: r.request, state: r.state, step: r.step, problem: r.problem, startedAt: new Date(r.started_at), finishedAt: r.finished_at ? new Date(r.finished_at) : null, actId: r.act_id, textless: r.textless });

/** 判断为什么跳过某一步要用到的 */
const FACTS = {
  slotted: sql`coalesce(jsonb_array_length(k.place -> 'slots'), 0) > 0`,
  registered: sql`exists (select 1 from knowledge_extractions e where e.family_id = k.key)`,
  apart: sql`exists (select 1 from mine m where m.kind = 'knowledge')`,
  hasSplit: sql`exists (select 1 from patent_documents p where p.family_id = k.key and p.parse_state = 'elements_done')`,
  unsplit: sql`exists (select 1 from patent_documents p where p.family_id = k.key and p.split_problem is not null)`,
  scanned: sql`exists (select 1 from document_pages p join uploaded_files u on u.id = p.upload_id where k.kind = 'document' and u.ref_id = k.request and p.scanned)`,
};
/** 同一件事的全部任务，新的在前。first 是列表上显示的那一个 */
async function relatedTasks(db: Db, id: number): Promise<{ key: string; tasks: (Task & { first: boolean })[] }> {
  const { rows } = await db.execute<TaskRow & Pick<Task, 'origin' | 'distil' | 'steps' | keyof typeof FACTS> & { first: boolean; key: string }>(sql`with ${keyed}, mine as (select * from keyed where key = (select key from keyed where id = ${id}))
    select k.*, k.id = (select k.id from mine k where k.kind <> 'upload' or k.id = ${id} order by ${headFirst} limit 1) as first,
      (select coalesce(jsonb_agg(distinct l.step), '[]'::jsonb) from job_logs l where l.job_id = k.id) || case when k.distil = 'done' then '["distil"]'::jsonb else '[]'::jsonb end as steps,
      ${sql.join(Object.entries(FACTS).map(([name, fact]) => sql`${fact} as ${sql.identifier(name)}`), sql`, `)}
    from mine k order by k.id desc`);
  return { key: rows[0]!.key, tasks: rows.map(({ origin, distil, steps, first, slotted, registered, apart, hasSplit, unsplit, scanned, ...r }) => ({ ...taskOf(r), origin, distil, steps, first, slotted, registered, apart, hasSplit, unsplit, scanned })) };
}

/** 专利抓取的列表：一件专利一行，各国的专利号合在一起。只上传过原件、没有抓取过的不列 */
const byPatent = (state?: PatentJobState) => sql`with ${keyed}, groups as (
    select key, max(coalesce(finished_at, started_at)) filter (where kind <> 'upload') as at, bool_or(textless) as bare from keyed where kind not in ('document', 'label', 'merge') group by key having bool_or(kind not in ('upload', 'split'))),
  heads as (select distinct on (k.key) k.*, g.at, k.state = 'done' and g.bare as lacking from keyed k join groups g on g.key = k.key where k.kind <> 'upload' order by k.key, ${headFirst}),
  chosen as (select * from heads ${state === undefined ? sql`` : state === 'busy' ? sql`where state in ('queued', 'running')` : state === 'textless' ? sql`where lacking` : sql`where state = ${state} and not lacking`})`;
export const listPatentJobs = (db: Db, state?: PatentJobState, page?: string) =>
  readPage(db, page, async (tx) => (await tx.execute<{ n: number }>(sql`${byPatent(state)} select count(*)::int as n from chosen`)).rows[0]!.n, async (tx, limit, offset) => {
    const { rows } = await tx.execute<TaskRow & { name: string; title: string | null; domains: string[]; lacking: boolean }>(sql`${byPatent(state)} select h.*,
        coalesce((select f.request from keyed f where f.key = h.key and f.kind = 'fetch' order by f.started_at desc, f.id desc limit 1),
          (select p.effective_publication from patent_documents p where p.family_id = h.key order by p.parse_state = 'elements_done' desc, p.country, p.doc_id limit 1), h.request) as name,
        coalesce((select p.title from patent_documents p where p.family_id = h.key limit 1), (select u.title from unplaced_families u where u.family_id = h.key)) as title,
        coalesce((select jsonb_agg(distinct d) from patent_documents p, jsonb_object_keys(p.domain_slots) d where p.family_id = h.key),
          case when h.place ->> 'domain' is null then '[]'::jsonb else jsonb_build_array(h.place ->> 'domain') end) as domains
      from chosen h order by case h.state when 'running' then 0 when 'queued' then 1 else 2 end, h.at desc, h.id desc limit ${limit} offset ${offset}`);
    return rows.map((r) => ({ ...taskOf(r), /** 最近一次不是抓取的，也按整件专利写明 */ textless: r.lacking, name: r.name, title: r.title, domains: r.domains }));
  });

/** 这几个任务并入提炼以后的样子 */
export async function readTasks(db: Db | Tx, ids: number[]): Promise<Map<number, ReturnType<typeof taskOf>>> {
  if (!ids.length) return new Map();
  const { rows } = await db.execute<TaskRow>(sql`select t.* from ${tasks} t where t.id in (${sql.join(ids, sql`, `)})`);
  return new Map(rows.map((r) => [r.id, taskOf(r)]));
}

/** 一个任务每一步的结果；接着做的提炼算作最后一步 */
export async function listJobLogs(db: Db, id: number) {
  const { parentId, startedAt } = ingestJobs;
  const parts = db.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(parentId, id), sql`${startedAt} >= (select p.started_at from ingest_jobs p where p.id = ${id})`));
  const logs = await db.select({ id: jobLogs.id, jobId: jobLogs.jobId, step: jobLogs.step, level: jobLogs.level, message: jobLogs.message, loggedAt: jobLogs.loggedAt }).from(jobLogs).where(or(eq(jobLogs.jobId, id), inArray(jobLogs.jobId, parts))).orderBy(asc(jobLogs.id));
  return logs.map(({ jobId, step, ...l }) => ({ ...l, step: jobId === id ? step as ShownStep : 'distil' as const }));
}

/** 详情固定显示走得最完整的那次抓取或上传，一样完整的取最早的；没有抓取过的，以及文档和补标部位的，显示打开的这一个 */
function mainTask(tasks: Task[], opened: Task): Task {
  if (['document', 'label', 'merge'].includes(opened.kind)) return opened;
  return tasks.filter((t) => ['fetch', 'upload'].includes(t.kind)).reduceRight<Task | undefined>((best, t) => (!best || t.steps.length > best.steps.length ? t : best), undefined) ?? opened;
}

/** 没有这个任务时返回 null。打开并入抓取的提炼，就是打开那次抓取 */
export async function getJob(db: Db, asked: number) {
  const [part] = (await db.execute<{ id: number }>(sql`select case when ${isPart} then j.parent_id else j.id end as id from ingest_jobs j where j.id = ${asked}`)).rows;
  if (!part) return null;
  const { key, tasks: all } = await relatedTasks(db, part.id);
  const opened = all.find((t) => t.id === part.id)!;
  const { origin: _origin, ...main } = mainTask(all, opened);
  const [found] = await db.select({ ...summary, uploadId: sql<number | null>`(${ingestJobs.place} ->> 'uploadId')::int` }).from(ingestJobs).where(eq(ingestJobs.id, main.id));
  const { uploadId: _id, ...job } = { ...found!, ...main };
  const [upload] = JOB_PAGE[opened.kind] !== 'upload' ? [] : await db.select({ id: sql<number | null>`(${ingestJobs.place} ->> 'uploadId')::int` }).from(ingestJobs).where(eq(ingestJobs.id, opened.id));
  const [file] = !upload ? [] : await db.select({
    id: uploadedFiles.id, fileName: uploadedFiles.fileName, kind: uploadedFiles.kind, title: uploadedFiles.title, authorOrPublisher: uploadedFiles.authorOrPublisher, edition: uploadedFiles.edition, url: uploadedFiles.url,
    uploadedAt: uploadedFiles.uploadedAt,
  }).from(uploadedFiles).where(upload.id === null ? eq(uploadedFiles.refId, opened.request) : eq(uploadedFiles.id, upload.id));
  // 这一次没有认出家族的，用同一件专利的其他任务或库里认出的
  const ofPatent = !['label', 'document', 'merge'].includes(job.kind);
  const patents = ofPatent ? await withPdf(db, await listFamilyPatents(db, key)) : [];
  return {
    ...job, origin: all.find((t) => t.id === job.id)!.origin, logs: await listJobLogs(db, job.id), file: file ?? null,
    /** 打开的是哪一个；与显示的不同时，在处理记录里展开它 */
    opened: { id: opened.id, kind: opened.kind },
    related: all,
    /** 显示的这次没有提炼，后来别的任务提炼成功了。看做成的时间：排队比抓取早、重试以后才做成的也算 */
    distilledLater: all.some((t) => t.id !== main.id && t.finishedAt !== null && t.finishedAt > main.startedAt && (t.kind === 'knowledge' ? t.state : t.distil) === 'done'),
    /** 库里现有的整个家族 */
    patents,
    document: job.kind === 'document' ? await getDocumentResult(db, job.request) : null,
    /** 从这个家族提炼的设计知识 */
    extraction: ofPatent ? await getExtractionResult(db, key, patents.map((p) => p.docId)) : null,
  };
}

/** 各菜单旁的数字：失败的任务归到所属的页 */
export const countBadges = (db: Db) =>
  snapshot(db, async (tx) => {
    const { rows: failed } = await tx.execute<{ kind: JobKind; n: number }>(sql`select t.kind, count(*)::int as n from ${tasks} t where t.state = 'failed' group by t.kind`);
    const lost = (page: JobPage) => failed.filter((f) => JOB_PAGE[f.kind] === page).reduce((n, f) => n + f.n, 0);
    const patents = (await tx.execute<{ n: number }>(sql`${byPatent('failed')} select count(*)::int as n from chosen`)).rows[0]!.n;
    const { missing, kinds, split, slots, labels, conclusions } = await readReview(tx);
    return {
      /** 有失败没有解决的专利，与列表按失败筛选的件数相同 */
      fetch: patents, upload: lost('upload'),
      review: lost('review') + missing.length + kinds.length + split.length + slots.length + conclusions.length + labels.length,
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

/** 改了间隔或重新启用后，从现在起算；以前点的“立即运行”不再算数 */
export async function updateSchedule(db: Db, kind: ScheduleKind, { revision, settings: { days, enabled } }: ScheduleUpdate) {
  const same = sql`${schedules.days} = ${days} and ${schedules.enabled}`;
  const [row] = await db.update(schedules).set({
    days, enabled, revision: sql`${schedules.revision} + 1`,
    nextRunAt: sql`case when ${same} then ${schedules.nextRunAt} else now() + ${days} * interval '1 day' end`,
    requestedBy: sql`case when ${same} then ${schedules.requestedBy} end`,
  }).where(and(eq(schedules.kind, kind), eq(schedules.revision, revision))).returning(scheduleView);
  if (!row) throw new UserError('已在别处改过，没有保存。请关闭后重新打开再改');
  return row;
}
export async function runScheduleNow(db: Db, kind: ScheduleKind, by: string) {
  const { rowCount } = await db.update(schedules).set({ nextRunAt: sql`now()`, requestedBy: by }).where(and(eq(schedules.kind, kind), eq(schedules.enabled, true)));
  if (!rowCount) throw new UserError('这项定期任务已停用，请先启用');
  return {};
}

/** 到时间的定期任务，给每个家族排一个任务。停机期间错过的只补一次；数据源停用或暂停时先不排，等恢复 */
export async function fireSchedules(db: Db, familiesOf: () => Promise<string[]>): Promise<void> {
  const due = and(eq(schedules.enabled, true), lte(schedules.nextRunAt, sql`now()`));
  if (!(await db.$count(schedules, due)) || !(await sourcesReady(db))) return;
  const families = await familiesOf();
  await db.transaction(async (tx) => {
    const fired = await tx.select({ kind: schedules.kind, days: schedules.days, by: schedules.requestedBy }).from(schedules).where(due).for('update');
    for (const { kind, days, by } of fired) {
      await tx.update(schedules).set({ nextRunAt: sql`now() + ${days} * interval '1 day'`, requestedBy: null }).where(eq(schedules.kind, kind));
      await enqueueJobs(tx, kind, families, by ? { reason: '手动开始定期任务', by, via: '定期任务' } : { reason: `到了${kind === 'status' ? '复查' : '查找'}时间，每 ${days} 天一次`, via: '系统定期任务' });
    }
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
      ...labels.map((l) => ({ key: `labels-${l.domain}`, country: null, name: l.name, reason: `${l.families.length} 个专利家族还没有标注新增的部位` })),
    ];
    const changes = (await pendingChanges(tx)).map(({ id, kind, target, title }) => ({ id, kind, target, title }));
    const reports = await tx.select({ id: errorReports.id, targetId: errorReports.targetId, description: errorReports.description, reportedBy: errorReports.reportedBy, reportedOn: errorReports.reportedOn }).from(errorReports).where(eq(errorReports.status, 'open')).orderBy(desc(errorReports.id));
    const chosen = (await tx.select({ step: modelSteps.step }).from(modelSteps)).map((s) => s.step);
    const models = { none: !(await tx.$count(modelSettings)), steps: MODEL_STEPS.filter((s) => !chosen.includes(s)) };
    return { background, jobs, review, statuses: statuses.filter((s) => !rechecks.some((r) => r.docId === s.docId)), rechecks, coverage, reports, changes, models };
  });
