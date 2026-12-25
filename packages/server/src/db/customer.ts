import { CHECKS_DISAGREE, type CustomerCheckInput, explainLight } from '@mech-design/shared';
import { and, asc, desc, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { findOwners } from './renamed.ts';
import { customerRegisterChecks, patentDocuments, patentRights } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

type Check = typeof customerRegisterChecks.$inferSelect;
interface Matched {
  /** 用来显示灯号，也是修改时改的那一条 */
  customer: Check | null;
  /** 也只对应到这件专利的其他查册：换编号前后各登记过，或原来分开的几条记录后来并成一件 */
  others: Check[];
  /** 对应到多件专利的，不知道是不是这一件 */
  shared: Check[];
}
const key = (docId: string, country: string) => JSON.stringify([docId, country]);
const disagree = ({ customer, others }: Matched) => others.some((c) => c.statusLight !== customer!.statusLight);

/**
 * 全部本公司查册，对应到现在的专利。凡是要用本公司查册的地方都从这里取，不直接按编号关联：
 * 专利换了编号后，查册记录仍是登记时的编号，而更新知识包不改客户的数据。
 * 查册由人逐条登记，条数不多，一次读出。
 */
export async function loadCustomerChecks(tx: Tx) {
  const checks = await tx.select().from(customerRegisterChecks).orderBy(desc(customerRegisterChecks.checkedOn), desc(customerRegisterChecks.updatedAt), asc(customerRegisterChecks.docId), asc(customerRegisterChecks.country));
  const owners = await findOwners(tx, checks.map((c) => c.docId));
  const matched = new Map<string, Matched>();
  // 用现在的编号登记的优先，其次是查册日期最近的
  for (const check of [...checks.filter((c) => owners.get(c.docId)![0] === c.docId), ...checks.filter((c) => owners.get(c.docId)![0] !== c.docId)]) {
    const ids = owners.get(check.docId)!;
    for (const id of ids) {
      const at = key(id, check.country);
      const m = matched.get(at) ?? { customer: null, others: [], shared: [] };
      matched.set(at, m);
      if (ids.length > 1) m.shared.push(check);
      else if (m.customer) m.others.push(check);
      else m.customer = check;
    }
  }
  const of = (docId: string, country: string): Matched => matched.get(key(docId, country)) ?? { customer: null, others: [], shared: [] };
  return {
    checks,
    owners,
    of,
    /** 叠加本公司查册后的灯号。几条查册结论不同，或说不准是哪一件的查册不是“失效”时，都不显示白灯 */
    light(patent: Parameters<typeof explainLight>[0], right: typeof patentRights.$inferSelect): ReturnType<typeof explainLight> {
      const found = of(right.docId, right.country);
      if (disagree(found)) return CHECKS_DISAGREE;
      const result = explainLight(patent, right, found.customer);
      return result.light === 'WHITE' && found.shared.some((c) => c.statusLight !== 'WHITE') ? CHECKS_DISAGREE : result;
    },
  };
}

/** 要先读出全部查册再决定改哪几条，因此逐个进行；不影响查询 */
const oneAtATime = (tx: Tx) => tx.execute(sql`lock table ${customerRegisterChecks} in share row exclusive mode`);

const rowsOf = (checks: Pick<Check, 'docId' | 'country'>[]): SQL => or(...checks.map((c) => and(eq(customerRegisterChecks.docId, c.docId), eq(customerRegisterChecks.country, c.country))))!;

/**
 * 登记或修改本公司查册，保存后立即生效。该件在该国没有法律状态时返回 null。
 * 换编号前登记的就改那一条，仍记原来的编号：公开号一直留在专利里，再换编号也对得上。这件在该国只留一条
 */
export async function saveCustomerCheck(db: Db, docId: string, country: string, input: CustomerCheckInput) {
  return db.transaction(async (tx) => {
    await oneAtATime(tx);
    const [right] = await tx.select({ docId: patentRights.docId }).from(patentRights).where(and(eq(patentRights.docId, docId), eq(patentRights.country, country)));
    if (!right) return null;
    const { customer, others } = (await loadCustomerChecks(tx)).of(docId, country);
    if (others.length) await tx.delete(customerRegisterChecks).where(rowsOf(others));
    const [saved] = await tx
      .insert(customerRegisterChecks)
      .values({ docId: customer?.docId ?? docId, country, ...input })
      .onConflictDoUpdate({ target: [customerRegisterChecks.docId, customerRegisterChecks.country], set: { ...input, updatedAt: sql`now()` } })
      .returning();
    return saved!;
  });
}

/** 撤销这件专利在该国的本公司查册，恢复产品方结果；原来没有登记的返回 null */
export async function deleteCustomerCheck(db: Db, docId: string, country: string) {
  return db.transaction(async (tx) => {
    await oneAtATime(tx);
    const { customer, others } = (await loadCustomerChecks(tx)).of(docId, country);
    if (!customer) return null;
    await tx.delete(customerRegisterChecks).where(rowsOf([customer, ...others]));
    return {};
  });
}

/** 没有生效、要由人处理的本公司查册。several 对应到多件专利，disagree 同一件的几条结论不同，no_right 专利在该国没有法律状态，removed 专利已不在库里 */
export type CheckProblem = 'several' | 'disagree' | 'no_right' | 'removed';

async function findUnsettled(tx: Tx) {
  const { checks, owners, of } = await loadCustomerChecks(tx);
  const ids = [...new Set([...owners.values()].flat())];
  const rights = ids.length ? await tx.select({ docId: patentRights.docId, country: patentRights.country }).from(patentRights).where(inArray(patentRights.docId, ids)) : [];
  const known = new Set(rights.map((r) => key(r.docId, r.country)));
  const problemOf = ({ docId, country }: Check): CheckProblem | null => {
    const [owner, ...more] = owners.get(docId)!;
    if (!owner) return 'removed';
    if (more.length) return 'several';
    if (!known.has(key(owner, country))) return 'no_right';
    return disagree(of(owner, country)) ? 'disagree' : null;
  };
  return checks.flatMap((check) => {
    const problem = problemOf(check);
    return problem ? [{ ...check, problem, owners: owners.get(check.docId)! }] : [];
  });
}

export const listUnsettledChecks = (db: Db) =>
  snapshot(db, async (tx) => {
    const rows = await findUnsettled(tx);
    const ids = [...new Set(rows.flatMap((r) => r.owners))];
    const patents = ids.length ? await tx.select({ docId: patentDocuments.docId, effectivePublication: patentDocuments.effectivePublication }).from(patentDocuments).where(inArray(patentDocuments.docId, ids)) : [];
    // 同一件的几条排在一起
    const place = (r: (typeof rows)[number]) => key(r.owners[0] ?? r.docId, r.country);
    return rows
      .sort((a, b) => place(a).localeCompare(place(b)))
      .map(({ owners, updatedAt: _, ...r }) => ({ ...r, patents: owners.map((id) => patents.find((p) => p.docId === id)!) }));
  });

/** 撤销一条没有生效的查册，docId 是登记时的编号。没有这一条时返回 null；已经对应上的要到专利页撤销 */
export async function deleteUnsettledCheck(db: Db, docId: string, country: string) {
  return db.transaction(async (tx) => {
    await oneAtATime(tx);
    const row = and(eq(customerRegisterChecks.docId, docId), eq(customerRegisterChecks.country, country));
    if (!(await tx.$count(customerRegisterChecks, row))) return null;
    if (!(await findUnsettled(tx)).some((c) => c.docId === docId && c.country === country)) throw Object.assign(new UserError('这条查册已经处理过，请刷新页面'), { statusCode: 409 });
    await tx.delete(customerRegisterChecks).where(row);
    return {};
  });
}
