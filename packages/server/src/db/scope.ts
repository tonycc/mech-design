// 只查了库里已有的专利：各国在库几件、最近一次入库是哪天。查出 0 件不等于没有风险

import { Jurisdiction } from '@mech-design/shared';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { UserError } from './client.ts';
import { libraryHistory } from './library-schema.ts';
import { patentDocuments, patentRights } from './schema.ts';
import type { Tx } from './snapshot.ts';

export function checkCountries(countries: string[]): void {
  for (const c of countries) {
    const result = Jurisdiction.safeParse(c);
    if (!result.success) throw new UserError(result.error.issues[0]?.message);
  }
}

/** patents 是在库的发明和实用新型件数，含已确认失效的；addedOn 是其中最近一件第一次入库的日期，一件也没有时为 null */
export interface Stock { country: string; patents: number; addedOn: string | null }

/** 第一次写入的时间；以后改动记录不算入库 */
const firstAdded = (tx: Tx) => tx.select({ docId: libraryHistory.recordId, at: sql<Date>`min(${libraryHistory.at})`.as('first_at') }).from(libraryHistory).where(eq(libraryHistory.kind, 'patent')).groupBy(libraryHistory.recordId).as('added');
const screened = ne(patentDocuments.patentRightType, 'design');

/** 所选各国，按给出的先后，在库 0 件的也列出 */
export async function stockIn(tx: Tx, countries: string[]): Promise<Stock[]> {
  if (!countries.length) return [];
  const added = firstAdded(tx);
  const rows = await tx.select({ country: patentRights.country, patents: sql<number>`count(distinct ${patentDocuments.docId})::int`, addedOn: sql<string | null>`to_char(max(${added.at}), 'YYYY-MM-DD')` })
    .from(patentRights).innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId)).leftJoin(added, eq(added.docId, patentDocuments.docId))
    .where(and(screened, inArray(patentRights.country, countries))).groupBy(patentRights.country);
  return [...new Set(countries)].map((country) => rows.find((r) => r.country === country) ?? { country, patents: 0, addedOn: null });
}

/** 全库，按受理局分列，欧洲专利算一处 */
export async function wholeStock(tx: Tx): Promise<Stock[]> {
  const added = firstAdded(tx);
  return tx.select({ country: patentDocuments.country, patents: sql<number>`count(*)::int`, addedOn: sql<string | null>`to_char(max(${added.at}), 'YYYY-MM-DD')` })
    .from(patentDocuments).leftJoin(added, eq(added.docId, patentDocuments.docId)).where(screened).groupBy(patentDocuments.country).orderBy(patentDocuments.country);
}
