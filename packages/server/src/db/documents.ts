// 论文、标准、手册的处理过程：逐页文字、拆出的结论，以及处理完的标记

import { type ConclusionDraft, isDocumentKind } from '@mech-design/shared';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { documentConclusions, documentPages, ingestJobs, reviewItems, uploadedFiles } from './collection-schema.ts';
import { enqueueJobs } from './jobs.ts';
import { holdConclusion } from './review.ts';
import type { Tx } from './snapshot.ts';
import { attachUploadJob, getUpload } from './uploads.ts';

export type DocumentPage = typeof documentPages.$inferSelect;
export type DocumentConclusion = typeof documentConclusions.$inferSelect;
export type NewConclusion = Pick<DocumentConclusion, 'pageNo' | 'batch' | 'record' | 'quotes' | 'language' | 'reason' | 'attempts' | 'objection'>;

/** 排上处理这份文件的任务，返回任务编号；失败的从头再来，已做完的页和批次不重做 */
export async function enqueueDocument(tx: Tx, { id, refId }: { id: number; refId: string }): Promise<number> {
  await enqueueJobs(tx, 'document', [refId], { uploadId: id });
  const [job] = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'document'), eq(ingestJobs.request, refId), inArray(ingestJobs.state, ['queued', 'running', 'failed'])));
  await attachUploadJob(tx, id, job!.id);
  return job!.id;
}

const ofUpload = (id: number) => eq(documentPages.uploadId, id);
/** 没有处理的页回到停下的那一步 */
export const reopenPages = (db: Db | Tx, uploadId: number) =>
  db.update(documentPages).set({ state: sql`case when ${documentPages.text} <> '' then 'ready' when ${documentPages.scanned} then 'to_scan' else 'to_extract' end`, problem: null, tries: 0 }).where(and(ofUpload(uploadId), eq(documentPages.state, 'failed')));

/** 开始处理以前上传、还没有处理的文件，或再处理一次没有处理的页。没有这份文件时返回 null */
export const processUpload = (db: Db, id: number) =>
  db.transaction(async (tx) => {
    const [file] = await tx.select().from(uploadedFiles).where(eq(uploadedFiles.id, id)).for('update');
    if (!file) return null;
    if (!isDocumentKind(file.kind) || !file.path || !file.refId) throw new UserError('只有论文、标准和手册的原件需要处理');
    if (file.processedAt) {
      const { rowCount } = await reopenPages(tx, id);
      if (!rowCount) throw new UserError('这份文件已经处理过，请刷新页面');
      await tx.update(uploadedFiles).set({ processedAt: null }).where(eq(uploadedFiles.id, id));
    }
    return { jobId: await enqueueDocument(tx, { id, refId: file.refId }) };
  });

export const listPages = (db: Db | Tx, uploadId: number) => db.select().from(documentPages).where(eq(documentPages.uploadId, uploadId)).orderBy(asc(documentPages.no));
/** 一次写入全部页；已经写过的不改 */
export const savePages = (db: Db, uploadId: number, pages: Omit<typeof documentPages.$inferInsert, 'uploadId'>[]) =>
  db.transaction(async (tx) => {
    // 一条语句的参数有上限
    for (let i = 0; i < pages.length; i += 500) await tx.insert(documentPages).values(pages.slice(i, i + 500).map((p) => ({ ...p, uploadId }))).onConflictDoNothing();
  });
/** 整份都读不出来的不留下，排除原因后从头再来 */
export const clearPages = (db: Db, uploadId: number) => db.delete(documentPages).where(ofUpload(uploadId));
export const savePage = (db: Db, uploadId: number, no: number, change: Partial<Pick<DocumentPage, 'state' | 'text' | 'problem' | 'scanned' | 'pictures' | 'tries'>>) =>
  db.update(documentPages).set(change).where(and(ofUpload(uploadId), eq(documentPages.no, no)));
export const countPageTries = (db: Db, uploadId: number, list: number[]) =>
  db.update(documentPages).set({ tries: sql`${documentPages.tries} + 1` }).where(and(ofUpload(uploadId), inArray(documentPages.no, list)));
/** 识别不清的再识别一次 */
export const rescanPages = (db: Db, uploadId: number) =>
  db.update(documentPages).set({ state: 'to_scan', problem: null, text: '' }).where(and(ofUpload(uploadId), eq(documentPages.state, 'unclear'), eq(documentPages.scanned, true)));

export const listConclusions = (db: Db | Tx, uploadId: number) => db.select().from(documentConclusions).where(eq(documentConclusions.uploadId, uploadId)).orderBy(asc(documentConclusions.id));
/** 存下一批的结论，并标明这几页已经拆过；中途退出时要么都有，要么都没有 */
export const saveConclusions = (db: Db, uploadId: number, pages: number[], conclusions: NewConclusion[]) =>
  db.transaction(async (tx) => {
    const { rowCount } = await tx.update(documentPages).set({ split: true, tries: 0 }).where(and(ofUpload(uploadId), inArray(documentPages.no, pages), eq(documentPages.split, false)));
    if (rowCount !== pages.length) throw new UserError('这几页已经拆过，没有重复保存');
    if (conclusions.length) await tx.insert(documentConclusions).values(conclusions.map((c) => ({ ...c, uploadId })));
  });
/** 存下修改的结果：一条可能改成几条。中途退出时要么都换，要么都没有换 */
export const replaceConclusions = (db: Db, uploadId: number, old: number[], conclusions: NewConclusion[]) =>
  db.transaction(async (tx) => {
    const { rowCount } = await tx.delete(documentConclusions).where(and(inArray(documentConclusions.id, old), eq(documentConclusions.settled, false)));
    if (rowCount !== old.length) throw new UserError('这几条结论已经改过，没有重复保存');
    if (conclusions.length) await tx.insert(documentConclusions).values(conclusions.map((c) => ({ ...c, uploadId })));
  });
export const saveConclusionReviews = (db: Db, changes: ({ id: number } & Partial<Pick<DocumentConclusion, 'reviewed' | 'sameModel' | 'objection' | 'reason'>>)[]) =>
  db.transaction(async (tx) => {
    for (const { id, ...change } of changes) await tx.update(documentConclusions).set(change).where(eq(documentConclusions.id, id));
  });
export const countReviewTries = (db: Db, ids: number[]) => db.update(documentConclusions).set({ tries: sql`${documentConclusions.tries} + 1` }).where(inArray(documentConclusions.id, ids));
export const saveConclusionTerms = (db: Db, found: { id: number; terms: NonNullable<DocumentConclusion['terms']> }[]) =>
  db.transaction(async (tx) => {
    for (const { id, terms } of found) await tx.update(documentConclusions).set({ terms }).where(eq(documentConclusions.id, id));
  });
/** 文档的结论用到的标准用语 */
export const documentTermIds = async (db: Db): Promise<string[]> => {
  const { rows } = await db.execute<{ id: string }>(sql`select distinct t ->> 'id' as id from ${documentConclusions}, jsonb_array_elements(${documentConclusions.terms}) t where ${documentConclusions.terms} is not null`);
  return rows.map((r) => r.id);
};
/** 用语并入另一条以后，文档的结论改用那一条 */
export async function replaceDocumentTerm(tx: Tx, from: string, to: NonNullable<DocumentConclusion['terms']>[number]): Promise<void> {
  const rows = await tx.select({ id: documentConclusions.id, terms: documentConclusions.terms }).from(documentConclusions).where(sql`${documentConclusions.terms} @> ${JSON.stringify([{ id: from }])}::jsonb`).for('update');
  for (const { id, terms } of rows) await tx.update(documentConclusions).set({ terms: [...new Map(terms!.map((t) => (t.id === from ? to : t)).map((t) => [t.id, t])).values()] }).where(eq(documentConclusions.id, id));
}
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
  await tx.update(documentConclusions).set({ settled: true }).where(eq(documentConclusions.uploadId, uploadId));
  return uploadId;
}

/** 任务页显示的结果：没有用上的页和拆出的结论。待处理里改好收录的，给出新的编号 */
export async function getDocumentResult(db: Db, refId: string) {
  const [file] = await db.select({ id: uploadedFiles.id, format: uploadedFiles.format, processedAt: uploadedFiles.processedAt }).from(uploadedFiles).where(eq(uploadedFiles.refId, refId));
  if (!file) return null;
  const pages = await db.select({ state: documentPages.state, scanned: documentPages.scanned, split: documentPages.split, count: sql<number>`count(*)::int` }).from(documentPages).where(ofUpload(file.id)).groupBy(documentPages.state, documentPages.scanned, documentPages.split);
  const count = (test: (p: (typeof pages)[number]) => boolean) => pages.filter(test).reduce((n, p) => n + p.count, 0);
  const noted = await db.select({ no: documentPages.no, state: documentPages.state, problem: documentPages.problem, pictures: documentPages.pictures }).from(documentPages)
    .where(and(ofUpload(file.id), or(inArray(documentPages.state, ['unclear', 'failed']), eq(documentPages.pictures, true)))).orderBy(asc(documentPages.no));
  const conclusions = await db.select({
    id: documentConclusions.id, kind: sql<string>`${documentConclusions.record} ->> 'kind'`, statement: sql<string>`${documentConclusions.record} ->> 'statement'`,
    quotes: documentConclusions.quotes, language: documentConclusions.language, reason: documentConclusions.reason, recordId: documentConclusions.recordId,
    sameModel: documentConclusions.sameModel, settled: documentConclusions.settled, reviewItemId: documentConclusions.reviewItemId, action: reviewItems.action, editedId: reviewItems.target,
  }).from(documentConclusions).leftJoin(reviewItems, eq(reviewItems.id, documentConclusions.reviewItemId)).where(eq(documentConclusions.uploadId, file.id)).orderBy(asc(documentConclusions.pageNo), asc(documentConclusions.id));
  return {
    unit: file.format === 'pdf' ? '页' as const : '段' as const,
    uploadId: file.id, processed: Boolean(file.processedAt),
    total: count(() => true), toExtract: count((p) => p.state === 'to_extract'), scans: count((p) => p.scanned), toScan: count((p) => p.state === 'to_scan'), ready: count((p) => p.state === 'ready'), split: count((p) => p.split),
    unclear: noted.filter((p) => p.state === 'unclear').map(({ no, problem }) => ({ no, problem })),
    failed: noted.filter((p) => p.state === 'failed').map(({ no, problem }) => ({ no, problem })),
    /** 文字页上有图片，其中的文字没有识别 */
    pictures: noted.filter((p) => p.state === 'ready' && p.pictures).map((p) => p.no),
    conclusions: conclusions.map(({ action, editedId, recordId, settled, ...c }) => ({
      ...c,
      /** 已经发布的编号 */
      recordId: settled ? (action === 'edited' ? editedId : c.reviewItemId ? null : recordId) : null,
      dropped: action === 'dropped',
    })),
  };
}
