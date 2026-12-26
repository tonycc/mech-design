import { Jurisdiction } from '@mech-design/shared';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import { UserError } from './client.ts';
import { patentCoverage, patentDocuments } from './schema.ts';
import type { Tx } from './snapshot.ts';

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
