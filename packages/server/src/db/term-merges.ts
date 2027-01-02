// 归并零件名称时判断过的结果，避免同样的两个名称反复花钱

import type { TermVerdict } from '@mech-design/shared';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { documentConclusions, ingestJobs, scannedTerms, termVerdicts, uploadedFiles } from './collection-schema.ts';

/** a、b 是两条用语的编号，按字符先后；编号可能给了别的零件，名称对不上的不算。families 是判断时用到它们的家族和文档 */
export interface StoredVerdict { a: string; b: string; aName: string; bName: string; verdict: TermVerdict; reason: string; families: string[] }
export const listTermVerdicts = (db: Db): Promise<StoredVerdict[]> => db.select().from(termVerdicts);
export async function saveTermVerdicts(db: Db, list: StoredVerdict[]): Promise<void> {
  if (list.length) {
    await db.insert(termVerdicts).values(list).onConflictDoUpdate({
      target: [termVerdicts.a, termVerdicts.b],
      set: { aName: sql`excluded.a_name`, bName: sql`excluded.b_name`, verdict: sql`excluded.verdict`, reason: sql`excluded.reason`, families: sql`excluded.families` },
    });
  }
}

/** 已经找过有没有相同名称的：编号 → 当时的名称 */
export const listScannedTerms = async (db: Db): Promise<Map<string, string>> => new Map((await db.select().from(scannedTerms)).map((r) => [r.id, r.name]));
export async function saveScannedTerms(db: Db, terms: { id: string; name: string }[]): Promise<void> {
  if (terms.length) await db.insert(scannedTerms).values(terms.map(({ id, name }) => ({ id, name }))).onConflictDoUpdate({ target: scannedTerms.id, set: { name: sql`excluded.name` } });
}
/** 用语删去的、或要再找一次的，不再算找过。只建了知识库的没有这张表 */
export async function forgetScannedTerms(db: Pick<Db, 'delete' | 'execute'>, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { rows } = await db.execute(sql`select to_regclass('scanned_terms') is not null as present`);
  if (rows[0]!.present) await db.delete(scannedTerms).where(inArray(scannedTerms.id, ids));
}

/** 已收录的文档结论用到哪些用语，连同引文 */
export const documentTermUses = async (db: Pick<Db, 'select'>) =>
  (await db.select({ refId: uploadedFiles.refId, title: uploadedFiles.title, recordId: documentConclusions.recordId, record: documentConclusions.record, quotes: documentConclusions.quotes, terms: documentConclusions.terms })
    .from(documentConclusions).innerJoin(uploadedFiles, eq(uploadedFiles.id, documentConclusions.uploadId))
    .where(and(isNotNull(documentConclusions.recordId), eq(documentConclusions.settled, true), isNotNull(documentConclusions.terms))).orderBy(documentConclusions.id))
    .map((r) => ({ ...r, refId: r.refId!, recordId: r.recordId!, terms: r.terms! }));

/** 最近一次归并 */
export const lastMerge = async (db: Db) =>
  (await db.select({ state: ingestJobs.state, targets: ingestJobs.targets }).from(ingestJobs).where(eq(ingestJobs.kind, 'merge')).orderBy(desc(ingestJobs.id)).limit(1))[0];
