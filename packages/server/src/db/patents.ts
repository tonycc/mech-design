import { explainLight, LIGHT_ORDER } from '@mech-design/shared';
import { and, eq, exists, getTableColumns, inArray, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from './client.ts';
import { checkCountries, findGaps } from './coverage.ts';
import { patentClaims, patentDocuments, patentRights } from './schema.ts';
import { snapshot } from './snapshot.ts';

export interface PatentQuery {
  domain: string;
  slots: string[];
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

/**
 * 按功能部位和国家取专利，按灯号排序。家族中任一件命中，整个家族一并取出；只有白灯不取。
 * 灯号以 light 为准，reason 是原因；right.statusLight 是记录里的原值，没有考虑是否已拆解。
 * uncovered 是没有有效采集记录、或与官方库核对不一致的“国家 × 部位”，不为空时查出 0 件不代表没有风险。
 */
export async function findPatents(db: Db, { domain, slots, countries, on }: PatentQuery) {
  if (!slots.length || !countries.length) throw new Error('功能部位和国家都不能为空');
  checkCountries(countries);
  const { searchText: _p, ...patentFields } = getTableColumns(patentDocuments);
  const { searchText: _c, ...claimFields } = getTableColumns(patentClaims);
  return snapshot(db, async (tx) => {
    const member = alias(patentDocuments, 'member');
    const hit = tx
      .select({ one: sql`1` })
      .from(member)
      .where(and(eq(member.familyId, patentDocuments.familyId), or(...slots.map((s) => sql`${member.domainSlots} @> ${JSON.stringify({ [domain]: [s] })}::jsonb`))));
    const rows = await tx
      .select({ patent: patentFields, right: patentRights })
      .from(patentRights)
      .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
      .where(and(inArray(patentRights.country, countries), ne(patentRights.statusLight, 'WHITE'), exists(hit)))
      .orderBy(patentRights.country, patentDocuments.docId);
    const rights = rows
      .map((r) => ({ ...r, ...explainLight(r.patent, r.right) }))
      .sort((a, b) => LIGHT_ORDER[a.light] - LIGHT_ORDER[b.light]);

    const docIds = [...new Set(rights.map((r) => r.patent.docId))];
    const claims = docIds.length
      ? await tx
          .select(claimFields)
          .from(patentClaims)
          .where(and(inArray(patentClaims.docId, docIds), inArray(patentClaims.kind, ['independent', 'cross_reference', 'to_confirm'])))
          .orderBy(patentClaims.docId, patentClaims.claimNo)
      : [];
    const gaps = await findGaps(tx, [{ domain, slots }], countries, on);
    return {
      patents: rights.map((r) => ({ ...r, claims: claims.filter((c) => c.docId === r.patent.docId) })),
      uncovered: gaps.map(({ country, slot }) => ({ country, slot })),
    };
  });
}
