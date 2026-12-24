import { explainLight, LIGHT_ORDER } from '@mech-design/shared';
import { and, eq, exists, getTableColumns, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { type Db, UserError } from './client.ts';
import { checkCountries, findGaps } from './coverage.ts';
import { customerCheckOn, customerLight } from './customer.ts';
import { customerRegisterChecks, patentClaims, patentDocuments, patentRights } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

export interface PatentQuery {
  domain: string;
  slots: string[];
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

const { searchText: _p, ...patentFields } = getTableColumns(patentDocuments);
const { searchText: _c, ...claimFields } = getTableColumns(patentClaims);

/** 所选国家里与部位相关的专利，含白灯，按灯号排序，灯号已叠加客户查册。家族中任一件命中，整个家族一并取出 */
export async function patentsInSlots(tx: Tx, { domain, slots, countries }: Omit<PatentQuery, 'on'>) {
  const member = alias(patentDocuments, 'member');
  const hit = tx
    .select({ one: sql`1` })
    .from(member)
    .where(and(eq(member.familyId, patentDocuments.familyId), or(...slots.map((s) => sql`${member.domainSlots} @> ${JSON.stringify({ [domain]: [s] })}::jsonb`))));
  const rows = await tx
    .select({ patent: patentFields, right: patentRights, customer: customerRegisterChecks.statusLight })
    .from(patentRights)
    .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
    .leftJoin(customerRegisterChecks, customerCheckOn)
    .where(and(inArray(patentRights.country, countries), exists(hit)))
    .orderBy(patentRights.country, patentDocuments.docId);
  return rows
    .map(({ customer, ...r }) => ({ ...r, ...explainLight(r.patent, r.right, customerLight(customer)) }))
    .sort((a, b) => LIGHT_ORDER[a.light] - LIGHT_ORDER[b.light]);
}

/** 需要比对的权利要求：独立、引用其他主题和待人工确认的，不含从属和已删除的 */
export async function claimsOf(tx: Tx, docIds: string[]) {
  if (!docIds.length) return [];
  return tx
    .select(claimFields)
    .from(patentClaims)
    .where(and(inArray(patentClaims.docId, [...new Set(docIds)]), inArray(patentClaims.kind, ['independent', 'cross_reference', 'to_confirm'])))
    .orderBy(patentClaims.docId, patentClaims.claimNo);
}

/**
 * 按功能部位和国家取专利，按灯号排序。家族中任一件命中，整个家族一并取出；只有白灯不取。
 * 灯号以 light 为准，reason 是原因，已叠加客户查册；right.statusLight 是记录里的原值，没有考虑是否已拆解。
 * uncovered 是没有有效采集记录、或与官方库核对不一致的“国家 × 部位”，不为空时查出 0 件不代表没有风险。
 */
export async function findPatents(db: Db, { domain, slots, countries, on }: PatentQuery) {
  if (!slots.length || !countries.length) throw new UserError('功能部位和国家都不能为空');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const rights = (await patentsInSlots(tx, { domain, slots, countries })).filter((r) => r.light !== 'WHITE');
    const claims = await claimsOf(tx, rights.map((r) => r.patent.docId));
    const gaps = await findGaps(tx, [{ domain, slots }], countries, on);
    return {
      patents: rights.map((r) => ({ ...r, claims: claims.filter((c) => c.docId === r.patent.docId) })),
      uncovered: gaps.map(({ country, slot }) => ({ country, slot })),
    };
  });
}
