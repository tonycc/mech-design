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
  const all = { path: null, sha256: null, url: null, problem: null, failures: 0, unreachable: false, nextTryAt: null, ...values };
  const set = { ...all, checkedAt: sql`now()` };
  await db.insert(patentPdfs).values({ publication, ...all }).onConflictDoUpdate({ target: patentPdfs.publication, set });
};
export const pdfSaved = (db: Db, publication: string, file: { path: string; sha256: string; url: string }) => put(db, publication, file);
/** 网页上没有 PDF 的链接 */
export const pdfAbsent = (db: Db, publication: string) => put(db, publication, {});
/** 再抓取时网页上才有链接，或换了地址：记下新的，由后台去取 */
export const pdfFound = (db: Db, publication: string, url: string) =>
  db.update(patentPdfs).set({ url, problem: null, failures: 0, unreachable: false, nextTryAt: null }).where(and(eq(patentPdfs.publication, publication), isNull(patentPdfs.path), sql`${patentPdfs.url} is distinct from ${url}`));
const failuresOf = async (db: Db, publication: string) => (await readPdfs(db, [publication])).get(publication)?.failures ?? 0;
/** 连不上网站，或对方要求放慢，不是这一件的问题：不计次数，过后再试 */
export const pdfPostponed = async (db: Db, publication: string, { url, reason, seconds, unreachable }: { url: string; reason: string; seconds: number; unreachable: boolean }): Promise<void> =>
  put(db, publication, { url, problem: reason, failures: await failuresOf(db, publication), unreachable, nextTryAt: new Date(Date.now() + seconds * 1000) });
/** 存放 PDF 的网站刚才还连不上，先不要去取 */
export const pdfSiteDown = async (db: Db): Promise<boolean> => (await db.$count(patentPdfs, and(patentPdfs.unreachable, sql`${patentPdfs.nextTryAt} > now()`))) > 0;
export async function pdfFailed(db: Db, publication: string, { url, reason, transient }: { url: string; reason: string; transient: boolean }): Promise<void> {
  const failures = (await failuresOf(db, publication)) + 1;
  await put(db, publication, { url, problem: reason, failures, nextTryAt: new Date(Date.now() + retryDelay(failures, transient) * 1000) });
}
