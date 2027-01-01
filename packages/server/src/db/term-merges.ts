// 归并零件名称时判断过的结果，避免同样的两个名称反复花钱

import type { TermVerdict } from '@mech-design/shared';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { documentConclusions, ingestJobs, scannedTerms, termVerdicts, uploadedFiles } from './collection-schema.ts';

/** a、b 是两个名称，按字符先后；families 是判断时用到它们的家族和文档 */
export interface StoredVerdict { a: string; b: string; verdict: TermVerdict; reason: string; families: string[] }
export const listTermVerdicts = (db: Db, domainId: string): Promise<StoredVerdict[]> =>
  db.select({ a: termVerdicts.a, b: termVerdicts.b, verdict: termVerdicts.verdict, reason: termVerdicts.reason, families: termVerdicts.families }).from(termVerdicts).where(eq(termVerdicts.domainId, domainId));
export async function saveTermVerdicts(db: Db, domainId: string, list: StoredVerdict[]): Promise<void> {
  if (list.length) {
    await db.insert(termVerdicts).values(list.map((v) => ({ ...v, domainId }))).onConflictDoUpdate({
      target: [termVerdicts.domainId, termVerdicts.a, termVerdicts.b], set: { verdict: sql`excluded.verdict`, reason: sql`excluded.reason`, families: sql`excluded.families` },
    });
  }
}

/** 已经找过有没有相同名称的 */
export const listScannedTerms = async (db: Db, domainId: string): Promise<string[]> =>
  (await db.select({ name: scannedTerms.name }).from(scannedTerms).where(eq(scannedTerms.domainId, domainId))).map((r) => r.name);
export async function saveScannedTerms(db: Db, domainId: string, names: string[]): Promise<void> {
  if (names.length) await db.insert(scannedTerms).values(names.map((name) => ({ domainId, name }))).onConflictDoNothing();
}

/** 用语删去的、或要再找一次的，不再算找过。只建了知识库的没有这张表 */
export async function forgetScannedTerms(db: Pick<Db, 'delete' | 'execute'>, domainId: string, names: string[]): Promise<void> {
  if (!names.length) return;
  const { rows } = await db.execute(sql`select to_regclass('scanned_terms') is not null as present`);
  if (rows[0]!.present) await db.delete(scannedTerms).where(and(eq(scannedTerms.domainId, domainId), inArray(scannedTerms.name, names)));
}

/** 已收录的文档结论用到哪些用语，连同引文 */
export const documentTermUses = async (db: Pick<Db, 'select'>) =>
  (await db.select({ refId: uploadedFiles.refId, title: uploadedFiles.title, recordId: documentConclusions.recordId, record: documentConclusions.record, quotes: documentConclusions.quotes, terms: documentConclusions.terms })
    .from(documentConclusions).innerJoin(uploadedFiles, eq(uploadedFiles.id, documentConclusions.uploadId))
    .where(and(isNotNull(documentConclusions.recordId), eq(documentConclusions.settled, true), isNotNull(documentConclusions.terms))).orderBy(documentConclusions.id))
    .map((r) => ({ ...r, refId: r.refId!, recordId: r.recordId!, terms: r.terms! }));

/** 一个品类最近一次归并 */
export const lastMerge = async (db: Db, domainId: string) =>
  (await db.select({ state: ingestJobs.state, targets: ingestJobs.targets }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'merge'), eq(ingestJobs.request, domainId))).orderBy(desc(ingestJobs.id)).limit(1))[0];
