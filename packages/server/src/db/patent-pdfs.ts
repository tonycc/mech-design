// 抓取专利时另存的 PDF：哪些存下了，哪些没有，何时再试

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { patentPdfs } from './collection-schema.ts';
import { retryDelay } from './fetching.ts';

export type PatentPdf = typeof patentPdfs.$inferSelect;
/** saved 已另存；absent 数据源没有；failed 有但没有取到 */
export type PdfState = 'saved' | 'absent' | 'failed';
export const pdfStateOf = (row: PatentPdf | undefined): PdfState | null => (!row ? null : row.path ? 'saved' : row.problem ? 'failed' : row.url ? null : 'absent');
/** 接连这么多次没有取到的，不再自动补；再抓取这个家族时仍会试 */
const MAX_FAILURES = 6;

export async function readPdfs(db: Db, publications: string[]): Promise<Map<string, PatentPdf>> {
  const rows = publications.length ? await db.select().from(patentPdfs).where(inArray(patentPdfs.publication, publications)) : [];
  return new Map(rows.map((r) => [r.publication, r]));
}
/** 没有取到的，到了再试的时间没有 */
export const pdfDue = (row: PatentPdf): boolean => row.failures < MAX_FAILURES && (!row.nextTryAt || row.nextTryAt.getTime() <= Date.now());

const put = async (db: Db, publication: string, values: Partial<typeof patentPdfs.$inferInsert>) => {
  const all = { path: null, sha256: null, url: null, problem: null, failures: 0, nextTryAt: null, ...values };
  const set = { ...all, checkedAt: sql`now()` };
  await db.insert(patentPdfs).values({ publication, ...all }).onConflictDoUpdate({ target: patentPdfs.publication, set });
};
export const pdfSaved = (db: Db, publication: string, file: { path: string; sha256: string; url: string }) => put(db, publication, file);
/** 网页上没有 PDF 的链接 */
export const pdfAbsent = (db: Db, publication: string) => put(db, publication, {});
/** 以前没有链接的网页，再抓取时有了：记下地址，由后台去取 */
export const pdfFound = (db: Db, publication: string, url: string) =>
  db.update(patentPdfs).set({ url }).where(and(eq(patentPdfs.publication, publication), isNull(patentPdfs.path), isNull(patentPdfs.problem)));
export async function pdfFailed(db: Db, publication: string, { url, reason, transient }: { url: string; reason: string; transient: boolean }): Promise<void> {
  const failures = ((await readPdfs(db, [publication])).get(publication)?.failures ?? 0) + 1;
  await put(db, publication, { url, problem: reason, failures, nextTryAt: new Date(Date.now() + retryDelay(failures, transient) * 1000) });
}
