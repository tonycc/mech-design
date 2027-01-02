// 从专利提炼设计知识的进度和结论

import { COMMAND, type ConclusionDraft, type JobOrigin, recordHash, type Seen, type SourceQuote } from '@mech-design/shared';
import { and, asc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { extractedConclusions, ingestJobs, knowledgeExtractions, reviewItems } from './collection-schema.ts';
import { enqueueJobs, MAX_INTERRUPTIONS, requestJob } from './jobs.ts';
import { holdConclusion } from './review.ts';
import { libraryHistory } from './library-schema.ts';
import type { Tx } from './snapshot.ts';

export type Extraction = typeof knowledgeExtractions.$inferSelect;
export type NewExtracted = Pick<typeof extractedConclusions.$inferInsert, 'term' | 'batch' | 'record' | 'quotes' | 'language' | 'reason' | 'attempts' | 'objection' | 'basis' | 'recordId' | 'writtenHash' | 'reviewItemId'>;

const ofFamily = (familyId: string) => eq(extractedConclusions.familyId, familyId);
const mark = (db: Db | Tx, familyIds: string[]) => db.insert(knowledgeExtractions).values(familyIds.map((familyId) => ({ familyId }))).onConflictDoNothing();

/** 登记这个任务新建的家族，拆好后才会排上提炼。以前入库的不登记，由人点名开始 */
export async function registerNewFamilies(db: Db, jobId: number, familyIds: string[]): Promise<void> {
  if (!familyIds.length) return;
  const { recordId } = libraryHistory;
  const first = await db.selectDistinctOn([recordId], { id: recordId, jobId: libraryHistory.jobId }).from(libraryHistory).where(and(eq(libraryHistory.kind, 'family'), inArray(recordId, familyIds))).orderBy(recordId, asc(libraryHistory.id));
  const added = first.filter((r) => r.jobId === jobId).map((r) => r.id);
  if (added.length) await mark(db, added);
}
/** 以前那次抓取留下的失败，由这次接着做：关闭它，不改成这次的 */
const closeOthers = (tx: Tx, familyIds: string[], parentId: number | null) => tx.update(ingestJobs).set({ state: 'closed' })
  .where(and(eq(ingestJobs.kind, 'knowledge'), inArray(ingestJobs.request, familyIds), eq(ingestJobs.state, 'failed'), isNotNull(ingestJobs.parentId), sql`${ingestJobs.parentId} is distinct from ${parentId}::int`, lt(ingestJobs.interruptions, MAX_INTERRUPTIONS)));
/** 排上提炼。只排登记过的：本次新建的，和点名提炼过的 */
export const enqueueExtraction = (db: Db, familyIds: string[], origin: JobOrigin | null = null, parentId: number | null = null) =>
  db.transaction(async (tx) => {
    if (!familyIds.length) return;
    const known = await tx.select({ id: knowledgeExtractions.familyId }).from(knowledgeExtractions).where(inArray(knowledgeExtractions.familyId, familyIds)).orderBy(asc(knowledgeExtractions.familyId));
    const ids = known.map((r) => r.id);
    await closeOthers(tx, ids, parentId);
    await enqueueJobs(tx, 'knowledge', ids, origin, { parentId });
  });
/** 正在抓取，或还有要拆解、发布的家族。排队等着抓取的不算，数据源停用时会一直排着 */
export const familiesInProgress = async (db: Db) =>
  (await db.selectDistinct({ id: ingestJobs.familyId }).from(ingestJobs).where(and(or(eq(ingestJobs.state, 'running'), and(eq(ingestJobs.state, 'queued'), notInArray(ingestJobs.step, ['fetch', 'check']))), notInArray(ingestJobs.kind, ['knowledge', 'summary', 'document', 'pdf']), isNotNull(ingestJobs.familyId)))).map((r) => r.id!);
/** 点名提炼一个家族：以前跳过的段落也再试一次。正在提炼时返回 false */
export const requestExtraction = (db: Db, familyId: string) =>
  db.transaction(async (tx) => {
    await mark(tx, [familyId]);
    await closeOthers(tx, [familyId], null);
    if (!(await requestJob(tx, 'knowledge', familyId, familyId, { reason: '点名重新提炼', via: COMMAND }))) return false;
    await tx.update(knowledgeExtractions).set({ gaps: [], tries: {} }).where(eq(knowledgeExtractions.familyId, familyId));
    return true;
  });

export const listExtractions = (db: Db) => db.select().from(knowledgeExtractions).orderBy(asc(knowledgeExtractions.familyId));
export async function getExtraction(db: Db | Tx, familyId: string): Promise<Extraction> {
  const [row] = await db.select().from(knowledgeExtractions).where(eq(knowledgeExtractions.familyId, familyId));
  if (!row) throw new UserError(`没有 ${familyId} 的提炼进度`);
  return row;
}
export const updateExtraction = (db: Db, familyId: string, change: Partial<Pick<Extraction, 'docId' | 'tried' | 'gaps' | 'tries'>>) => db.update(knowledgeExtractions).set(change).where(eq(knowledgeExtractions.familyId, familyId));

/** 连同人对它做过的处理。published 是它现在对应的设计知识：自动发布的，或由人改好收录的 */
export async function listExtracted(db: Db | Tx, familyId: string) {
  const rows = await db.select({ row: extractedConclusions, action: reviewItems.action, target: reviewItems.target }).from(extractedConclusions)
    .leftJoin(reviewItems, eq(reviewItems.id, extractedConclusions.reviewItemId)).where(ofFamily(familyId)).orderBy(asc(extractedConclusions.id));
  return rows.map(({ row, action, target }) => ({ ...row, pageNo: null, dropped: action === 'dropped', /** 在待处理里，还没有人处理 */ open: Boolean(row.reviewItemId) && !action, /** 人改过以后，以人写的为准 */ added: action === 'edited' ? null : row.added, published: action === 'edited' ? target : row.recordId }));
}
export type Extracted = Awaited<ReturnType<typeof listExtracted>>[number];

const insert = async (tx: Tx, familyId: string, rows: NewExtracted[]) => { if (rows.length) await tx.insert(extractedConclusions).values(rows.map((r) => ({ ...r, familyId }))); };
/** 存下一段说明书或一批规避参考的结果，并记下做过了；中途退出时要么都有，要么都没有。replaced 是被这次结果换掉的 */
export const saveExtracted = (db: Db, familyId: string, rows: NewExtracted[], { done = [], compared = {}, replaced = [] }: { done?: string[]; compared?: Record<string, string>; replaced?: number[] }) =>
  db.transaction(async (tx) => {
    if (replaced.length) await tx.delete(extractedConclusions).where(and(ofFamily(familyId), inArray(extractedConclusions.id, replaced)));
    await insert(tx, familyId, rows);
    const [state] = await tx.select().from(knowledgeExtractions).where(eq(knowledgeExtractions.familyId, familyId)).for('update');
    await tx.update(knowledgeExtractions).set({ done: [...new Set([...state!.done, ...done])], compared: { ...state!.compared, ...compared } }).where(eq(knowledgeExtractions.familyId, familyId));
  });
/** 修改的结果：一条可能改成几条，编号和处理记录归第一条 */
export const replaceExtracted = (db: Db, changes: { old: Extracted; next: Pick<NewExtracted, 'batch' | 'record' | 'quotes' | 'language' | 'reason' | 'attempts' | 'objection'>[] }[]) =>
  db.transaction(async (tx) => {
    const ids = changes.map((c) => c.old.id);
    const { rowCount } = await tx.delete(extractedConclusions).where(and(inArray(extractedConclusions.id, ids), eq(extractedConclusions.settled, false)));
    if (rowCount !== ids.length) throw new UserError('这几条结论已经改过，没有重复保存');
    for (const { old, next } of changes) {
      const { term, basis, recordId, writtenHash, reviewItemId } = old;
      await insert(tx, old.familyId, next.map(({ batch, record, quotes, language, reason, attempts, objection }, i) => ({ batch, record, quotes, language, reason, attempts, objection, term, basis, ...(i ? {} : { recordId, writtenHash, reviewItemId }) })));
    }
  });
export const saveExtractedReviews = (db: Db, changes: ({ id: number } & Partial<Pick<Extracted, 'reviewed' | 'sameModel' | 'objection' | 'reason' | 'versions' | 'tries'>>)[]) =>
  db.transaction(async (tx) => {
    for (const { id, ...change } of changes) await tx.update(extractedConclusions).set(change).where(eq(extractedConclusions.id, id));
  });
export const countExtractedTries = (db: Db, ids: number[]) => db.update(extractedConclusions).set({ tries: sql`${extractedConclusions.tries} + 1` }).where(inArray(extractedConclusions.id, ids));
/** 来源变了，重新核对或修改；reason 是不用再改、直接进入待处理的原因 */
export const reopenExtracted = (db: Db, rows: { id: number; basis: string; objection: string | null; reason: string | null; record: ConclusionDraft['record']; quotes: Extracted['quotes'] }[]) =>
  db.transaction(async (tx) => {
    for (const { id, ...change } of rows) await tx.update(extractedConclusions).set({ ...change, absent: false, settled: false, reviewed: false, versions: null, attempts: 1, tries: 0 }).where(eq(extractedConclusions.id, id));
  });

/** 来源恢复了的，照收起以前的样子接着做 */
export const reviveExtracted = (db: Db, ids: number[]) => db.update(extractedConclusions).set({ absent: false, settled: false }).where(inArray(extractedConclusions.id, ids));
/** 待处理里等人决定的，涉及哪些已经发布的设计知识 */
export const recordsInReview = async (db: Db) =>
  (await db.select({ id: sql<string>`${reviewItems.draft} ->> 'replaces'` }).from(reviewItems).where(and(isNull(reviewItems.action), sql`${reviewItems.draft} ->> 'replaces' is not null`))).map((r) => r.id);
/** 待处理里提到过的已发布的设计知识，不管人处理了没有：换掉、另存和保持原样都是人的决定。一条与几条有关的，几条都算 */
export const recordsAsked = async (db: Db) =>
  (await db.select({ id: sql<string>`${reviewItems.draft} ->> 'replaces'`, related: sql<string[] | null>`${reviewItems.draft} #> '{base,related}'` }).from(reviewItems).where(sql`${reviewItems.draft} ->> 'replaces' is not null`)).flatMap((r) => [r.id, ...(r.related ?? [])]);

export interface Settled {
  published: { id: number; recordId: string; writtenHash: string | null; sameAs?: string; added?: Extracted['added'] }[];
  held: { id: number; reason: string; draft: ConclusionDraft; recordId?: string }[];
  /** 来源恢复成记录所依据的样子，不用再处理 */
  restored: { id: number; basis: string; record: ConclusionDraft['record']; quotes: Extracted['quotes'] }[];
  /** 来源里没有了的：先收起，没有处理的待处理一起删去 */
  absent: number[];
  /** 这次改写了的设计知识，改写前后的校验值 */
  rewritten: { recordId: string; from: string; to: string }[];
  /** 其中只撤回了出处、别的都没有变的：撤回前后的样子，和去掉了哪些来源和引文 */
  withdrawn: { recordId: string; from: Seen; to: Seen; sources: string[]; quotes: SourceQuote[] }[];
}

const isSameSeen = (a: Seen, b: Seen) => a.hash === b.hash && (['reviewed_by', 'reviewed_on', 'reviewed_hash', 'severity'] as const).every((k) => a.review[k] === b.review[k]);
/** 程序撤回了已发布那一条的出处：等着换掉它的草稿跟着去掉，免得保存时又写回去。撤回以前就有人动过的，或去掉后没有来源的，返回 undefined */
export function withoutSources(draft: ConclusionDraft, { from, to, sources, quotes }: Settled['withdrawn'][number]): ConclusionDraft | undefined {
  const { base, seen, record } = draft;
  const was = base ?? seen;
  if (!was || !isSameSeen(was, from)) return undefined;
  // 重新处理文档得出的，别处的来源记在 base 里
  if (base) return { ...draft, base: { ...base, ...to, added: { ...base.added, sources: base.added.sources.filter((s) => !sources.includes(s)) } } };
  const { source_quotes: had = [], source_basis: basis, ...rest } = record;
  const left = had.filter((q) => !quotes.some((x) => x.source === q.source && x.text === q.text && Boolean(x.measure) === Boolean(q.measure)));
  const own = record.sources?.filter((s) => !sources.includes(s) || left.some((q) => q.source === s));
  if (record.sources?.length && !own!.length) return undefined;
  const texts = Object.fromEntries(Object.entries(basis?.texts ?? {}).filter(([s]) => left.some((q) => q.source === s)));
  return {
    ...draft, seen: to,
    record: { ...rest, ...(own ? { sources: own } : {}), ...(left.length ? { source_quotes: left, source_basis: { ...(Object.keys(texts).length ? { texts } : {}), ...(basis?.comparison ? { comparison: basis.comparison } : {}) } } : {}) },
  };
}
/** 与写入记录同成同败 */
export async function finishExtraction(tx: Tx, familyId: string, { published, held, restored, absent, rewritten, withdrawn }: Settled): Promise<string> {
  const rows = new Map((await listExtracted(tx, familyId)).map((r) => [r.id, r]));
  const open = async (id: number) => {
    const itemId = rows.get(id)?.reviewItemId;
    return itemId && (await tx.$count(reviewItems, and(eq(reviewItems.id, itemId), isNull(reviewItems.action)))) ? itemId : undefined;
  };
  const close = async (id: number) => { const itemId = await open(id); if (itemId) await tx.delete(reviewItems).where(eq(reviewItems.id, itemId)); };
  const set = (id: number, change: Partial<typeof extractedConclusions.$inferInsert>) => tx.update(extractedConclusions).set(change).where(eq(extractedConclusions.id, id));
  // 程序自己改写的不算人改过，别的家族也一样；改写以前就与程序写的不同的，仍算人改过
  for (const { recordId, from, to } of rewritten) await tx.update(extractedConclusions).set({ writtenHash: to }).where(and(eq(extractedConclusions.recordId, recordId), eq(extractedConclusions.writtenHash, from)));
  for (const w of withdrawn) {
    const items = await tx.select({ id: reviewItems.id, draft: reviewItems.draft }).from(reviewItems).where(and(isNull(reviewItems.action), sql`${reviewItems.draft} ->> 'replaces' = ${w.recordId}`));
    for (const { id, draft } of items) {
      const next = withoutSources(draft!, w);
      if (next) await tx.update(reviewItems).set({ draft: next }).where(eq(reviewItems.id, id));
    }
  }
  for (const { id, recordId, writtenHash, sameAs, added } of published) {
    await close(id);
    await set(id, { recordId, writtenHash, sameAs: sameAs ?? null, added: added ?? null, reviewItemId: null, reason: null, objection: null, settled: true });
  }
  for (const { id, reason, draft, recordId } of held) {
    const itemId = await open(id);
    // 还没有处理的，换成新的内容，不另列一条
    if (itemId) await tx.update(reviewItems).set({ reason, draft, title: draft.record.statement || '没有写明结论' }).where(eq(reviewItems.id, itemId));
    // 人改好收录过的，编号记在那一次处理里，换了处理记录以后要留住
    const { published: known, added } = rows.get(id)!;
    await set(id, { reason, objection: null, settled: true, recordId: known ?? recordId ?? null, added, ...(itemId ? {} : { reviewItemId: await holdConclusion(tx, reason, draft) }) });
  }
  for (const { id, ...content } of restored) {
    await close(id);
    await set(id, { ...content, recordId: rows.get(id)!.published, added: rows.get(id)!.added, reviewItemId: null, reason: null, objection: null, reviewed: true, settled: true });
  }
  for (const id of absent) {
    await close(id);
    await set(id, { absent: true, settled: true, recordId: null, writtenHash: null, sameAs: null, added: null, reviewItemId: null });
  }
  return familyId;
}

/** 引文出自哪一件专利。只写了说明书的都出自这个家族；一条结论可以另有别处的来源，认不准时返回 null，不猜 */
export function quoteSource({ sources = [], source_quotes: known = [] }: Pick<ConclusionDraft['record'], 'sources' | 'source_quotes'>, { where, text }: { where: string; text: string }, members: string[]): string | null {
  if (where !== 'description') return where.includes('#') ? where : null;
  const own = [...new Set([...sources, ...known.map((q) => q.source)])].filter((s) => s.endsWith('#description') && members.includes(s.slice(0, s.lastIndexOf('#'))));
  const exact = own.filter((s) => known.some((q) => q.source === s && q.text === text));
  const found = exact.length ? exact : own;
  return found.length === 1 ? found[0]! : null;
}
/** 任务页显示的结果；members 是家族里各件专利的编号 */
export async function getExtractionResult(db: Db, familyId: string, members: string[]) {
  const [state] = await db.select().from(knowledgeExtractions).where(eq(knowledgeExtractions.familyId, familyId));
  if (!state) return null;
  return {
    gaps: state.gaps.map(({ text, problem }) => ({ text, problem })),
    conclusions: (await listExtracted(db, familyId)).filter((r) => !r.absent).map((r) => ({
      id: r.id, statement: r.record.statement, literalCheck: r.record.literal_check ?? null, quotes: r.quotes.map(({ where, text }) => ({ where, text, source: quoteSource(r.record, { where, text }, members) })), language: r.language, reason: r.settled ? r.reason : r.reason ?? r.objection,
      sameModel: r.sameModel, reviewItemId: r.reviewItemId, dropped: r.dropped,
      /** 已经发布的编号；来源变了、等人决定的，仍是原来那一条 */
      recordId: r.published, sameAs: r.sameAs, open: r.open, settled: r.settled,
    })),
  };
}
/** 提炼所依据的内容 */
export const extractionBasis = (docId: string | null, description: string | null, compared: Record<string, string>) => recordHash([docId, description, Object.entries(compared).sort(([a], [b]) => a.localeCompare(b))]);
