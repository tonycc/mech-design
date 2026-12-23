import { Jurisdiction } from '@mech-design/shared';
import { and, eq, exists, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from './client.ts';
import { patentClaims, patentCoverage, patentDocuments, patentRights } from './schema.ts';

export interface PatentQuery {
  domain: string;
  slots: string[];
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

/**
 * 按功能部位和国家取专利。家族中任一件命中，整个家族一并取出；只有白灯不取。
 * uncovered 是没有有效采集记录、或与官方库核对不一致的“国家 × 部位”，不为空时查出 0 件不代表没有风险。
 */
export async function findPatents(db: Db, { domain, slots, countries, on }: PatentQuery) {
  if (!slots.length || !countries.length) throw new Error('功能部位和国家都不能为空');
  for (const c of countries) {
    const result = Jurisdiction.safeParse(c);
    if (!result.success) throw new Error(`${c}：${result.error.issues[0]?.message}`);
  }
  const member = alias(patentDocuments, 'member');
  const hit = db
    .select({ one: sql`1` })
    .from(member)
    .where(and(eq(member.familyId, patentDocuments.familyId), or(...slots.map((s) => sql`${member.domainSlots} @> ${JSON.stringify({ [domain]: [s] })}::jsonb`))));
  const rights = await db
    .select({ patent: patentDocuments, right: patentRights })
    .from(patentRights)
    .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
    .where(and(inArray(patentRights.country, countries), ne(patentRights.statusLight, 'WHITE'), exists(hit)))
    .orderBy(patentRights.country, patentDocuments.docId);

  const docIds = [...new Set(rights.map((r) => r.patent.docId))];
  const claims = docIds.length
    ? await db
        .select()
        .from(patentClaims)
        .where(and(inArray(patentClaims.docId, docIds), inArray(patentClaims.kind, ['independent', 'cross_reference', 'to_confirm'])))
        .orderBy(patentClaims.docId, patentClaims.claimNo)
    : [];

  const covered = await db
    .select({ country: patentCoverage.country, slot: patentCoverage.componentSlot })
    .from(patentCoverage)
    .where(
      and(
        eq(patentCoverage.domainId, domain),
        eq(patentCoverage.officialCheckResult, '一致'),
        isNotNull(patentCoverage.checkedBy),
        sql`${patentCoverage.validUntil} >= ${on}`,
      ),
    );
  const done = new Set(covered.map((c) => `${c.country} ${c.slot}`));
  return {
    patents: rights.map((r) => ({ ...r, claims: claims.filter((c) => c.docId === r.patent.docId) })),
    uncovered: countries.flatMap((country) => slots.filter((slot) => !done.has(`${country} ${slot}`)).map((slot) => ({ country, slot }))),
  };
}
