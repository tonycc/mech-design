// 上传文件索引与手工录入来源候选

import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { type Db } from './client.ts';
import { uploadedFiles } from './collection-schema.ts';
import { readTasks } from './jobs.ts';
import { readPage } from './pages.ts';
import { designKnowledge, patentDocuments } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

export type UploadedFile = typeof uploadedFiles.$inferSelect;
export type NewUploadedFile = typeof uploadedFiles.$inferInsert;

/** 上传记录列表，带上关联任务的状态 */
export const listUploads = (db: Db, page?: string) =>
  readPage(db, page, (tx) => tx.$count(uploadedFiles), async (tx, limit, offset) => {
    const rows = await tx.select({
      id: uploadedFiles.id,
      refId: uploadedFiles.refId,
      domainId: uploadedFiles.domainId,
      kind: uploadedFiles.kind,
      fileName: uploadedFiles.fileName,
      format: uploadedFiles.format,
      path: uploadedFiles.path,
      publication: uploadedFiles.publication,
      title: uploadedFiles.title,
      authorOrPublisher: uploadedFiles.authorOrPublisher,
      edition: uploadedFiles.edition,
      url: uploadedFiles.url,
      jobId: uploadedFiles.jobId,
      processedAt: uploadedFiles.processedAt,
      uploadedAt: uploadedFiles.uploadedAt,
    })
    .from(uploadedFiles)
    .orderBy(desc(uploadedFiles.uploadedAt), desc(uploadedFiles.id))
    .limit(limit).offset(offset);
    const jobs = await readTasks(tx, rows.flatMap((r) => r.jobId ?? []));
    return rows.map((r) => {
      const job = r.jobId === null ? undefined : jobs.get(r.jobId);
      return { ...r, jobState: job?.state ?? null, jobStep: job?.step ?? null, jobProblem: job?.problem ?? null, textless: job?.textless ?? false, /** 重试时用的编号 */ actId: job?.actId ?? null };
    });
  });

export const getUpload = async (db: Db | Tx, id: number) => (await db.select().from(uploadedFiles).where(eq(uploadedFiles.id, id)))[0] ?? null;

export const findUploadBySha256 = async (db: Db | Tx, sha256: string) =>
  (await db.select().from(uploadedFiles).where(eq(uploadedFiles.sha256, sha256)))[0] ?? null;

export const findUploadByUrl = async (db: Db | Tx, url: string) =>
  (await db.select().from(uploadedFiles).where(eq(uploadedFiles.url, url)))[0] ?? null;

export const listUploadRefIds = async (db: Db | Tx) =>
  (await db.select({ refId: uploadedFiles.refId }).from(uploadedFiles).where(isNotNull(uploadedFiles.refId))).map((r) => r.refId!);

/** 同一链接同时登记时排队，拿到后须重新查重。随事务结束放开 */
export const lockUploadUrl = (tx: Tx, url: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`mech-design:upload-url:${url}`}))`);

/** 出处还没有写入知识库的，先上传的在前 */
export const listUnregistered = (db: Db | Tx) => db.select().from(uploadedFiles).where(eq(uploadedFiles.registered, false)).orderBy(asc(uploadedFiles.id));
export const markRegistered = (db: Db | Tx, ids: number[]) => db.update(uploadedFiles).set({ registered: true }).where(inArray(uploadedFiles.id, ids));

export const insertUpload = async (db: Db | Tx, file: NewUploadedFile) => {
  const [row] = await db.insert(uploadedFiles).values(file).returning();
  return row!;
};

export const attachUploadJob = (db: Db | Tx, id: number, jobId: number, path?: string) =>
  db.update(uploadedFiles).set(path === undefined ? { jobId } : { jobId, path }).where(eq(uploadedFiles.id, id));

/** 供手工录入页面联想的来源列表：已入库专利 + 已登记出处 */
export const listManualSources = (db: Db) =>
  snapshot(db, async (tx) => {
    const patents = await tx
      .select({
        docId: patentDocuments.docId,
        publication: patentDocuments.effectivePublication,
        title: patentDocuments.title,
      })
      .from(patentDocuments)
      .orderBy(asc(patentDocuments.docId));
    const refs = new Map<string, { refId: string; title: string }>();
    const uploaded = await tx
      .select({ refId: uploadedFiles.refId, title: uploadedFiles.title })
      .from(uploadedFiles)
      .where(and(isNotNull(uploadedFiles.refId), eq(uploadedFiles.registered, true)))
      .orderBy(asc(uploadedFiles.refId));
    for (const r of uploaded) if (r.refId) refs.set(r.refId, { refId: r.refId, title: r.title });
    const cited = await tx.select({ refs: designKnowledge.citedReferences }).from(designKnowledge);
    for (const row of cited) for (const r of row.refs) if (!refs.has(r.ref_id)) refs.set(r.ref_id, { refId: r.ref_id, title: r.title });
    return {
      patents,
      references: [...refs.values()].sort((a, b) => a.refId.localeCompare(b.refId)),
    };
  });
