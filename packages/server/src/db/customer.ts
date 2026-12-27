import { CHECK_OUTDATED, CHECKS_DISAGREE, compactNumber, type CustomerCheckCreate, type CustomerCheckUpdate, explainLight } from '@mech-design/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { findOwners } from './renamed.ts';
import { customerRegisterChecks, patentDocuments, patentRights } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

type Check = typeof customerRegisterChecks.$inferSelect;
interface Matched {
  /** 只对应到这件专利的查册。换编号前后各登记过，或原来分开的几条记录后来并成一件时，不止一条 */
  customers: Check[];
  /** 对应到多件专利的，不知道是不是这一件 */
  shared: Check[];
}
const key = (docId: string, country: string) => JSON.stringify([docId, country]);
const disagree = ({ customers }: Matched) => customers.some((c) => c.statusLight !== customers[0]!.statusLight);

/** now 里有没有 before 没有的公开号；只是顺序或写法不同的不算 */
const hasNew = (now: string[], before: string[]) => {
  const known = new Set(before.map(compactNumber));
  return now.some((p) => !known.has(compactNumber(p)));
};

/**
 * 全部本公司查册，对应到现在的专利。凡是要用本公司查册的地方都从这里取，不直接按编号关联：
 * 专利换了编号后，查册记录仍是登记时的编号，而重新导入知识不改客户的数据。
 * 查册由人逐条登记，条数不多，一次读出。
 */
export async function loadCustomerChecks(tx: Tx) {
  const checks = await tx.select().from(customerRegisterChecks).orderBy(desc(customerRegisterChecks.checkedOn), desc(customerRegisterChecks.updatedAt), asc(customerRegisterChecks.docId), asc(customerRegisterChecks.country));
  const owners = await findOwners(tx, checks.map((c) => c.docId));
  const ids = [...new Set([...owners.values()].flat())];
  const documents = ids.length ? await tx.select({ docId: patentDocuments.docId, publications: patentDocuments.publications }).from(patentDocuments).where(inArray(patentDocuments.docId, ids)) : [];
  const publications = new Map(documents.map((d) => [d.docId, d.publications]));
  const matched = new Map<string, Matched>();
  // 用现在的编号登记的在前，其次是查册日期最近的
  for (const check of [...checks.filter((c) => owners.get(c.docId)![0] === c.docId), ...checks.filter((c) => owners.get(c.docId)![0] !== c.docId)]) {
    const ids = owners.get(check.docId)!;
    for (const id of ids) {
      const at = key(id, check.country);
      const m = matched.get(at) ?? { customers: [], shared: [] };
      matched.set(at, m);
      (ids.length > 1 ? m.shared : m.customers).push(check);
    }
  }
  const of = (docId: string, country: string): Matched => matched.get(key(docId, country)) ?? { customers: [], shared: [] };
  /** 登记后又有新的公开文本。以前没有记下公开号的，用公开号登记的只算查过那一个文本，用申请号登记的算查过全部 */
  const outdated = (docId: string, check: Check) => {
    const now = publications.get(docId) ?? [];
    return hasNew(now, check.publications ?? (hasNew([check.docId], now) ? now : [check.docId]));
  };
  /** 查得都是“失效”，却没有一条查的是现在的全部公开文本 */
  const needsRecheck = (docId: string, country: string) => {
    const found = of(docId, country);
    return found.customers[0]?.statusLight === 'WHITE' && !disagree(found) && found.customers.every((c) => outdated(docId, c));
  };
  return {
    checks,
    owners,
    publications,
    of,
    needsRecheck,
    /** 叠加本公司查册后的灯号。几条查册结论不同、登记“失效”后有新的公开文本，或说不准是哪一件的查册不是“失效”时，都不显示白灯 */
    light(patent: Parameters<typeof explainLight>[0], right: typeof patentRights.$inferSelect): ReturnType<typeof explainLight> {
      const found = of(right.docId, right.country);
      if (disagree(found)) return CHECKS_DISAGREE;
      const result = explainLight(patent, right, found.customers[0]);
      if (result.conflict || (result.light === 'WHITE' && found.shared.some((c) => c.statusLight !== 'WHITE'))) return CHECKS_DISAGREE;
      return needsRecheck(right.docId, right.country) ? CHECK_OUTDATED : result;
    },
  };
}

const changed = (message: string) => Object.assign(new UserError(message), { statusCode: 409 });
const rowOf = (docId: string, country: string) => and(eq(customerRegisterChecks.docId, docId), eq(customerRegisterChecks.country, country));

/** 写入前锁住整张表：要先看全部查册再决定能不能写，因此逐个进行；不影响查询 */
const oneAtATime = (tx: Tx) => tx.execute(sql`lock table ${customerRegisterChecks} in share row exclusive mode`);

/** 取要改的一条；没有时返回 null，页面打开后又变过的报错 */
async function pick(tx: Tx, docId: string, country: string, updatedAt: string) {
  await oneAtATime(tx);
  const [check] = await tx.select().from(customerRegisterChecks).where(rowOf(docId, country));
  if (check && check.updatedAt !== updatedAt) throw changed('这条查册已被别人改过，请刷新页面');
  return check ?? null;
}

/** 存下的公开号须是查册人在页面上看到的；页面打开后又有新文本的，先看过再保存 */
function sameText(now: string[], seen: string[]) {
  if (hasNew(now, seen) || hasNew(seen, now)) throw changed('这件专利的公开文本有变化，请刷新页面');
  return now;
}
/** 取写入那一刻的时间，不取事务开始的时间：等锁的那个后写入，时间也应在后 */
const written = { updatedAt: sql`clock_timestamp()` };
const stamp = { docId: customerRegisterChecks.docId, updatedAt: customerRegisterChecks.updatedAt };

/** 登记本公司查册，保存后立即生效。该件在该国没有法律状态时返回 null；已经有的要改原来那条，不能另外登记 */
export async function createCustomerCheck(db: Db, docId: string, country: string, { publications, ...input }: CustomerCheckCreate) {
  return db.transaction(async (tx) => {
    await oneAtATime(tx);
    const [patent] = await tx
      .select({ publications: patentDocuments.publications })
      .from(patentRights)
      .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
      .where(and(eq(patentRights.docId, docId), eq(patentRights.country, country)));
    if (!patent) return null;
    if ((await loadCustomerChecks(tx)).of(docId, country).customers.length) throw changed('这件专利在该国已有本公司查册，请刷新页面');
    const [saved] = await tx.insert(customerRegisterChecks).values({ docId, country, ...input, publications: sameText(patent.publications, publications), ...written }).returning(stamp);
    return saved!;
  });
}

/** 对应到多件专利的不在专利页处理 */
function onlyOwner(owners: string[]) {
  if (owners.length > 1) throw changed('这条查册对应到多件专利，请到“目录”页处理');
  return owners[0];
}

/**
 * 修改一条本公司查册，docId 是登记时的编号；没有这一条时返回 null。只改这一条，仍记原来的编号：
 * 公开号一直留在专利里，再换编号也对得上。内容不变也能保存，表示已按现在的公开文本重新核对
 */
export async function updateCustomerCheck(db: Db, docId: string, country: string, { publications, updatedAt, ...input }: CustomerCheckUpdate) {
  return db.transaction(async (tx) => {
    if (!(await pick(tx, docId, country, updatedAt))) return null;
    const checks = await loadCustomerChecks(tx);
    const owner = onlyOwner(checks.owners.get(docId)!);
    if (!owner) throw changed('专利已不在库里，请刷新页面');
    const [saved] = await tx.update(customerRegisterChecks).set({ ...input, publications: sameText(checks.publications.get(owner) ?? [], publications), ...written }).where(rowOf(docId, country)).returning(stamp);
    return saved!;
  });
}

/** 在专利页撤销一条本公司查册，只撤这一条；没有时返回 null */
export async function deleteCustomerCheck(db: Db, docId: string, country: string, updatedAt: string) {
  return db.transaction(async (tx) => {
    if (!(await pick(tx, docId, country, updatedAt))) return null;
    onlyOwner((await findOwners(tx, [docId])).get(docId)!);
    await tx.delete(customerRegisterChecks).where(rowOf(docId, country));
    return {};
  });
}

/** 要由人处理的本公司查册。several 对应到多件专利，disagree 同一件的几条结论不同，outdated 登记“失效”后有新的公开文本，no_right 专利在该国没有法律状态，removed 专利已不在库里 */
export type CheckProblem = 'several' | 'disagree' | 'outdated' | 'no_right' | 'removed';

async function findUnsettled(tx: Tx) {
  const { checks, owners, of, needsRecheck } = await loadCustomerChecks(tx);
  const ids = [...new Set([...owners.values()].flat())];
  const rights = ids.length ? await tx.select({ docId: patentRights.docId, country: patentRights.country }).from(patentRights).where(inArray(patentRights.docId, ids)) : [];
  const known = new Set(rights.map((r) => key(r.docId, r.country)));
  const problemOf = ({ docId, country }: Check): CheckProblem | null => {
    const [owner, ...more] = owners.get(docId)!;
    if (!owner) return 'removed';
    if (more.length) return 'several';
    if (!known.has(key(owner, country))) return 'no_right';
    if (disagree(of(owner, country))) return 'disagree';
    return needsRecheck(owner, country) ? 'outdated' : null;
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
      .map(({ owners, publications: _, ...r }) => ({ ...r, patents: owners.map((id) => patents.find((p) => p.docId === id)!) }));
  });

/** 撤销一条待处理的查册，docId 是登记时的编号；没有这一条时返回 null，已经不用处理的报错 */
export async function deleteUnsettledCheck(db: Db, docId: string, country: string, updatedAt: string) {
  return db.transaction(async (tx) => {
    if (!(await pick(tx, docId, country, updatedAt))) return null;
    if (!(await findUnsettled(tx)).some((c) => c.docId === docId && c.country === country)) throw changed('这条查册已经处理过，请刷新页面');
    await tx.delete(customerRegisterChecks).where(rowOf(docId, country));
    return {};
  });
}
