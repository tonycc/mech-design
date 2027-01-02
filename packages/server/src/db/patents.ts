import { LIGHT_ORDER } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { loadCustomerChecks } from './customer.ts';
import { patentClaims, patentDocuments, patentRights } from './schema.ts';
import { checkCountries, stockIn } from './scope.ts';
import { snapshot, type Tx } from './snapshot.ts';

const { searchText: _p, ...patentFields } = getTableColumns(patentDocuments);
const { searchText: _c, ...claimFields } = getTableColumns(patentClaims);

/** 所选国家的全部专利，含白灯和外观设计，按灯号排序，灯号已叠加客户查册 */
export async function patentsIn(tx: Tx, countries: string[]) {
  if (!countries.length) return [];
  const rows = await tx
    .select({ patent: patentFields, right: patentRights })
    .from(patentRights)
    .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
    .where(inArray(patentRights.country, countries))
    .orderBy(patentRights.country, patentDocuments.docId);
  const checks = await loadCustomerChecks(tx);
  return rows
    .map((r) => ({ ...r, ...checks.light(r.patent, r.right) }))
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
 * 所选国家除白灯以外的全部专利，按灯号排序，不归类，也不筛选。
 * 灯号以 light 为准，reason 是原因，已叠加客户查册；right.statusLight 是记录里的原值，没有考虑是否已拆解。
 * stock 是各国在库的件数：只查了库里已有的，查出 0 件不代表没有风险。
 */
export async function findPatents(db: Db, { countries }: { countries: string[] }) {
  if (!countries.length) throw new UserError('国家不能为空');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const rights = (await patentsIn(tx, countries)).filter((r) => r.light !== 'WHITE');
    const claims = await claimsOf(tx, rights.map((r) => r.patent.docId));
    return {
      patents: rights.map((r) => ({ ...r, claims: claims.filter((c) => c.docId === r.patent.docId) })),
      stock: await stockIn(tx, countries),
    };
  });
}
