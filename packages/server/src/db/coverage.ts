import { type ChangeOf, coverageOf, Jurisdiction } from '@mech-design/shared';
import { and, asc, eq, isNotNull, or, sql } from 'drizzle-orm';
import { pendingChanges } from './changes.ts';
import { type Db, UserError } from './client.ts';
import { patentCoverage, patentDocuments } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

export interface Gap {
  domain: string;
  country: string;
  slot: string;
}

export function checkCountries(countries: string[]): void {
  for (const c of countries) {
    const result = Jurisdiction.safeParse(c);
    if (!result.success) throw new UserError(result.error.issues[0]?.message);
  }
}

/** 还没有按这些部位标注过的家族数：部位是以后新增的，按它查不到这些家族 */
export async function countUnchecked(tx: Tx, areas: { domain: string; slots: string[] }[]): Promise<number> {
  const places = areas.flatMap(({ domain, slots }) => slots.map((slot) => sql`${patentDocuments.slotsUnchecked} @> ${JSON.stringify({ [domain]: [slot] })}::jsonb`));
  return places.length ? (await tx.selectDistinct({ familyId: patentDocuments.familyId }).from(patentDocuments).where(or(...places))).length : 0;
}

/** 没有有效采集记录、或与官方库核对不一致的“国家 × 部位” */
export async function findGaps(tx: Tx, areas: { domain: string; slots: string[] }[], countries: string[], on: string): Promise<Gap[]> {
  const covered = await tx
    .select({ domain: patentCoverage.domainId, country: patentCoverage.country, slot: patentCoverage.componentSlot })
    .from(patentCoverage)
    .where(and(eq(patentCoverage.officialCheckResult, '一致'), isNotNull(patentCoverage.checkedBy), sql`${patentCoverage.validUntil} >= ${on}`));
  const lands = [...new Set(countries)];
  const key = (g: Gap) => `${g.domain} ${g.country} ${g.slot}`;
  const done = new Set(covered.map(key));
  return areas
    .flatMap(({ domain, slots }) => lands.flatMap((country) => [...new Set(slots)].map((slot) => ({ domain, country, slot }))))
    .filter((g) => !done.has(key(g)));
}

/** “采集记录”页：已发布的和待发布的，同一国家和部位的待发布排在前面 */
export const listCoverage = (db: Db, on: string) =>
  snapshot(db, async (tx) => {
    const published = (await tx.select().from(patentCoverage).orderBy(asc(patentCoverage.domainId), asc(patentCoverage.componentSlot), asc(patentCoverage.country))).map((r) => ({
      ...r, state: r.officialCheckResult !== '一致' || !r.checkedBy ? 'uncovered' as const : r.validUntil < on ? 'expired' as const : 'covered' as const,
    }));
    const pending = ((await pendingChanges(tx)).filter((c) => c.kind === 'coverage') as ChangeOf<'coverage'>[]).map((c) => {
      const r = coverageOf(c);
      return {
        domainId: c.payload.domain, country: r.country, componentSlot: r.component_slot, query: r.query, dataSource: r.data_source, searchedOn: r.searched_on,
        officialCheckResult: r.official_check_result, officialCheckNote: r.official_check_note ?? null, checkedBy: r.checked_by, validUntil: r.valid_until, state: 'pending' as const,
      };
    });
    return [...pending, ...published];
  });
