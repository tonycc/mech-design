// 从专利提炼设计知识的进度和结论

import { type ConclusionDraft, recordHash } from '@mech-design/shared';
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { extractedConclusions, ingestJobs, knowledgeExtractions, reviewItems } from './collection-schema.ts';
import { enqueueJobs, requestJob } from './jobs.ts';
import { holdConclusion } from './review.ts';
import { patentDocuments } from './schema.ts';
import type { Tx } from './snapshot.ts';

export type Extraction = typeof knowledgeExtractions.$inferSelect;
export type NewExtracted = Pick<typeof extractedConclusions.$inferInsert, 'term' | 'batch' | 'record' | 'quotes' | 'language' | 'reason' | 'attempts' | 'objection' | 'basis' | 'recordId' | 'writtenHash' | 'reviewItemId'>;

const ofFamily = (familyId: string) => eq(extractedConclusions.familyId, familyId);
const mark = (db: Db | Tx, familyIds: string[]) => db.insert(knowledgeExtractions).values(familyIds.map((familyId) => ({ familyId }))).onConflictDoNothing();

/** 登记本次新建的家族，拆好后才会排上提炼。须在第一次发布以前调用：已经发布过的是以前入库的，不登记，由人点名开始 */
export async function registerNewFamilies(db: Db, familyIds: string[]): Promise<void> {
  if (!familyIds.length) return;
  const old = new Set((await db.selectDistinct({ id: patentDocuments.familyId }).from(patentDocuments).where(inArray(patentDocuments.familyId, familyIds))).map((r) => r.id));
  const added = familyIds.filter((id) => !old.has(id));
  if (added.length) await mark(db, added);
}
/** 排上提炼。只排登记过的：本次新建的，和点名提炼过的 */
export const enqueueExtraction = (db: Db, familyIds: string[]) =>
  db.transaction(async (tx) => {
    if (!familyIds.length) return;
    const known = await tx.select({ id: knowledgeExtractions.familyId }).from(knowledgeExtractions).where(inArray(knowledgeExtractions.familyId, familyIds)).orderBy(asc(knowledgeExtractions.familyId));
    await enqueueJobs(tx, 'knowledge', known.map((r) => r.id));
  });
/** 正在抓取，或还有要拆解、发布的家族。排队等着抓取的不算，数据源停用时会一直排着 */
export const familiesInProgress = async (db: Db) =>
  (await db.selectDistinct({ id: ingestJobs.familyId }).from(ingestJobs).where(and(or(eq(ingestJobs.state, 'running'), and(eq(ingestJobs.state, 'queued'), notInArray(ingestJobs.step, ['fetch', 'place', 'check']))), notInArray(ingestJobs.kind, ['knowledge', 'document']), isNotNull(ingestJobs.familyId)))).map((r) => r.id!);
/** 点名提炼一个家族：以前跳过的段落也再试一次。正在提炼时返回 false */
export const requestExtraction = (db: Db, familyId: string) =>
  db.transaction(async (tx) => {
    await mark(tx, [familyId]);
    if (!(await requestJob(tx, 'knowledge', familyId, familyId))) return false;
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
  return rows.map(({ row, action, target }) => ({ ...row, pageNo: null, dropped: action === 'dropped', /** 在待处理里，还没有人处理 */ open: Boolean(row.reviewItemId) && !action, published: action === 'edited' ? target : row.recordId }));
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
export const saveExtractedReviews = (db: Db, changes: ({ id: number } & Partial<Pick<Extracted, 'reviewed' | 'sameModel' | 'objection' | 'reason'>>)[]) =>
  db.transaction(async (tx) => {
    for (const { id, ...change } of changes) await tx.update(extractedConclusions).set(change).where(eq(extractedConclusions.id, id));
  });
export const countExtractedTries = (db: Db, ids: number[]) => db.update(extractedConclusions).set({ tries: sql`${extractedConclusions.tries} + 1` }).where(inArray(extractedConclusions.id, ids));
/** 来源变了，重新核对或修改；reason 是不用再改、直接进入待处理的原因 */
export const reopenExtracted = (db: Db, rows: { id: number; basis: string; objection: string | null; reason: string | null; record: ConclusionDraft['record']; quotes: Extracted['quotes'] }[]) =>
  db.transaction(async (tx) => {
    for (const { id, ...change } of rows) await tx.update(extractedConclusions).set({ ...change, settled: false, reviewed: false, attempts: 1, tries: 0 }).where(eq(extractedConclusions.id, id));
  });

export interface Settled {
  published: { id: number; recordId: string; writtenHash: string | null; sameAs?: string }[];
  held: { id: number; reason: string; draft: ConclusionDraft }[];
  /** 来源已经没有、也从来没有发布过的，连同没有处理的待处理一起删去 */
  removed: number[];
}
/** 与写入记录同成同败 */
export async function finishExtraction(tx: Tx, familyId: string, { published, held, removed }: Settled): Promise<string> {
  const rows = new Map((await listExtracted(tx, familyId)).map((r) => [r.id, r]));
  const open = async (id: number) => {
    const itemId = rows.get(id)?.reviewItemId;
    return itemId && (await tx.$count(reviewItems, and(eq(reviewItems.id, itemId), isNull(reviewItems.action)))) ? itemId : undefined;
  };
  const close = async (id: number) => { const itemId = await open(id); if (itemId) await tx.delete(reviewItems).where(eq(reviewItems.id, itemId)); };
  for (const { id, recordId, writtenHash, sameAs } of published) {
    await close(id);
    await tx.update(extractedConclusions).set({ recordId, writtenHash, sameAs: sameAs ?? null, reviewItemId: null, reason: null, objection: null, settled: true }).where(eq(extractedConclusions.id, id));
  }
  for (const { id, reason, draft } of held) {
    const itemId = await open(id);
    // 还没有处理的，换成新的内容，不另列一条
    if (itemId) await tx.update(reviewItems).set({ reason, draft, title: draft.record.statement || '没有写明结论' }).where(eq(reviewItems.id, itemId));
    // 人改好收录过的，编号记在那一次处理里，换了处理记录以后要留住
    const recordId = rows.get(id)!.published;
    await tx.update(extractedConclusions).set({ reason, objection: null, settled: true, recordId, ...(itemId ? {} : { reviewItemId: await holdConclusion(tx, reason, draft) }) }).where(eq(extractedConclusions.id, id));
  }
  for (const id of removed) {
    await close(id);
    await tx.delete(extractedConclusions).where(eq(extractedConclusions.id, id));
  }
  return familyId;
}

/** 任务页显示的结果 */
export async function getExtractionResult(db: Db, familyId: string) {
  const [state] = await db.select().from(knowledgeExtractions).where(eq(knowledgeExtractions.familyId, familyId));
  if (!state) return null;
  return {
    gaps: state.gaps.map(({ text, problem }) => ({ text, problem })),
    conclusions: (await listExtracted(db, familyId)).map((r) => ({
      id: r.id, statement: r.record.statement, literalCheck: r.record.literal_check ?? null, quotes: r.quotes.map(({ where, text }) => ({ where, text })), language: r.language, reason: r.settled ? r.reason : r.reason ?? r.objection,
      sameModel: r.sameModel, reviewItemId: r.reviewItemId, dropped: r.dropped,
      /** 已经发布的编号；来源变了、等人决定的，仍是原来那一条 */
      recordId: r.published, sameAs: r.sameAs, open: r.open, settled: r.settled,
    })),
  };
}
/** 一个家族最近一次提炼的任务 */
export async function lastExtraction(db: Db, familyId: string) {
  const [job] = await db.select({ id: ingestJobs.id, state: ingestJobs.state, problem: ingestJobs.problem }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'knowledge'), eq(ingestJobs.request, familyId))).orderBy(sql`${ingestJobs.id} desc`).limit(1);
  return job ?? null;
}
/** 提炼所依据的内容 */
export const extractionBasis = (docId: string | null, description: string | null, compared: Record<string, string>) => recordHash([docId, description, Object.entries(compared).sort(([a], [b]) => a.localeCompare(b))]);
