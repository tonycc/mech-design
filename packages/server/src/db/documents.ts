// 论文、标准、手册的处理过程：逐页文字、拆出的结论，以及处理完的标记

import { type ConclusionDraft, isDocumentKind } from '@mech-design/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { documentConclusions, documentPages, ingestJobs, reviewItems, uploadedFiles } from './collection-schema.ts';
import { enqueueJobs } from './jobs.ts';
import { holdConclusion } from './review.ts';
import type { Tx } from './snapshot.ts';
import { attachUploadJob, getUpload } from './uploads.ts';

export type DocumentPage = typeof documentPages.$inferSelect;
export type DocumentConclusion = typeof documentConclusions.$inferSelect;
export type NewConclusion = Pick<DocumentConclusion, 'pageNo' | 'record' | 'quotes' | 'language' | 'reason'>;

/** 排上处理这份文件的任务，返回任务编号；失败的从头再来，已做完的页和批次不重做 */
export async function enqueueDocument(tx: Tx, { id, refId }: { id: number; refId: string }): Promise<number> {
  await enqueueJobs(tx, 'document', [refId], { uploadId: id });
  const [job] = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'document'), eq(ingestJobs.request, refId), inArray(ingestJobs.state, ['queued', 'running', 'failed'])));
  await attachUploadJob(tx, id, job!.id);
  return job!.id;
}

/** 开始处理以前上传、还没有处理的文件。没有这份文件时返回 null */
export const processUpload = (db: Db, id: number) =>
  db.transaction(async (tx) => {
    const [file] = await tx.select().from(uploadedFiles).where(eq(uploadedFiles.id, id)).for('update');
    if (!file) return null;
    if (!isDocumentKind(file.kind) || !file.path || !file.refId) throw new UserError('只有论文、标准和手册的原件需要处理');
    if (file.processedAt) throw new UserError('这份文件已经处理过，请刷新页面');
    return { jobId: await enqueueDocument(tx, { id, refId: file.refId }) };
  });

export const listPages = (db: Db | Tx, uploadId: number) => db.select().from(documentPages).where(eq(documentPages.uploadId, uploadId)).orderBy(asc(documentPages.no));
/** 一次写入全部页；已经写过的不改 */
export const savePages = (db: Db, uploadId: number, pages: Omit<typeof documentPages.$inferInsert, 'uploadId'>[]) =>
  db.transaction(async (tx) => {
    // 一条语句的参数有上限
    for (let i = 0; i < pages.length; i += 500) await tx.insert(documentPages).values(pages.slice(i, i + 500).map((p) => ({ ...p, uploadId }))).onConflictDoNothing();
  });
export const savePage = (db: Db, uploadId: number, no: number, change: Partial<Pick<DocumentPage, 'state' | 'text' | 'problem'>>) =>
  db.update(documentPages).set(change).where(and(eq(documentPages.uploadId, uploadId), eq(documentPages.no, no)));
/** 识别不清的再识别一次 */
export const rescanPages = (db: Db, uploadId: number) =>
  db.update(documentPages).set({ state: 'to_scan', problem: null, text: '' }).where(and(eq(documentPages.uploadId, uploadId), eq(documentPages.state, 'unclear'), eq(documentPages.scanned, true)));

export const listConclusions = (db: Db | Tx, uploadId: number) => db.select().from(documentConclusions).where(eq(documentConclusions.uploadId, uploadId)).orderBy(asc(documentConclusions.id));
/** 存下一批的结论，并标明这几页已经拆过；中途退出时要么都有，要么都没有 */
export const saveConclusions = (db: Db, uploadId: number, pages: number[], conclusions: NewConclusion[]) =>
  db.transaction(async (tx) => {
    const { rowCount } = await tx.update(documentPages).set({ split: true }).where(and(eq(documentPages.uploadId, uploadId), inArray(documentPages.no, pages), eq(documentPages.split, false)));
    if (rowCount !== pages.length) throw new UserError('这几页已经拆过，没有重复保存');
    if (conclusions.length) await tx.insert(documentConclusions).values(conclusions.map((c) => ({ ...c, uploadId })));
  });
export const saveConclusionTerms = (db: Db, found: { id: number; terms: NonNullable<DocumentConclusion['terms']> }[]) =>
  db.transaction(async (tx) => {
    for (const { id, terms } of found) await tx.update(documentConclusions).set({ terms }).where(eq(documentConclusions.id, id));
  });
/** 写文件以前先存下预定的编号：中途退出时，下次才认得出文件里的是哪几条 */
export const reserveConclusionIds = (db: Db, chosen: { id: number; recordId: string | null }[]) =>
  db.transaction(async (tx) => {
    for (const { id, recordId } of chosen) await tx.update(documentConclusions).set({ recordId }).where(eq(documentConclusions.id, id));
  });

export const isProcessed = async (db: Db | Tx, uploadId: number) => Boolean((await getUpload(db, uploadId))?.processedAt);
/** 标明这份文件已经处理，并把不合格的结论放进待处理；已经处理过的返回 null */
export async function finishDocument(tx: Tx, uploadId: number, held: { id: number; reason: string; draft: ConclusionDraft }[], terms: { id: number; terms: NonNullable<DocumentConclusion['terms']> }[]): Promise<number | null> {
  const { rowCount } = await tx.update(uploadedFiles).set({ processedAt: sql`now()` }).where(and(eq(uploadedFiles.id, uploadId), isNull(uploadedFiles.processedAt)));
  if (!rowCount) return null;
  for (const { id, reason, draft } of held) {
    const reviewItemId = await holdConclusion(tx, reason, draft);
    await tx.update(documentConclusions).set({ reason, reviewItemId, recordId: null }).where(eq(documentConclusions.id, id));
  }
  for (const t of terms) await tx.update(documentConclusions).set({ terms: t.terms }).where(eq(documentConclusions.id, t.id));
  return uploadId;
}

/** 任务页显示的结果：识别不清的页和拆出的结论。待处理里改好收录的，给出新的编号 */
export async function getDocumentResult(db: Db, refId: string) {
  const [file] = await db.select({ id: uploadedFiles.id, format: uploadedFiles.format, processedAt: uploadedFiles.processedAt }).from(uploadedFiles).where(eq(uploadedFiles.refId, refId));
  if (!file) return null;
  const pages = await db.select({ state: documentPages.state, scanned: documentPages.scanned, split: documentPages.split, count: sql<number>`count(*)::int` }).from(documentPages).where(eq(documentPages.uploadId, file.id)).groupBy(documentPages.state, documentPages.scanned, documentPages.split);
  const count = (test: (p: (typeof pages)[number]) => boolean) => pages.filter(test).reduce((n, p) => n + p.count, 0);
  const unclear = await db.select({ no: documentPages.no, problem: documentPages.problem }).from(documentPages).where(and(eq(documentPages.uploadId, file.id), eq(documentPages.state, 'unclear'))).orderBy(asc(documentPages.no));
  const conclusions = await db.select({
    id: documentConclusions.id, kind: sql<string>`${documentConclusions.record} ->> 'kind'`, statement: sql<string>`${documentConclusions.record} ->> 'statement'`,
    quotes: documentConclusions.quotes, language: documentConclusions.language, reason: documentConclusions.reason, recordId: documentConclusions.recordId,
    reviewItemId: documentConclusions.reviewItemId, action: reviewItems.action, editedId: reviewItems.target,
  }).from(documentConclusions).leftJoin(reviewItems, eq(reviewItems.id, documentConclusions.reviewItemId)).where(eq(documentConclusions.uploadId, file.id)).orderBy(asc(documentConclusions.pageNo), asc(documentConclusions.id));
  return {
    unit: file.format === 'pdf' ? '页' as const : '段' as const,
    scans: count((p) => p.scanned), toScan: count((p) => p.state === 'to_scan'), ready: count((p) => p.state === 'ready'), split: count((p) => p.split),
    unclear,
    conclusions: conclusions.map(({ action, editedId, recordId, ...c }) => ({
      ...c,
      /** 已经发布的编号 */
      recordId: file.processedAt ? (action === 'edited' ? editedId : c.reviewItemId ? null : recordId) : null,
      dropped: action === 'dropped',
    })),
  };
}
