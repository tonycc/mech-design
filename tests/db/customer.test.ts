import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type Api, buildApp, connect, type Db, findPatents, findStructures, hasPgroonga, migrateAll, schema } from '@mech-design/server';
import { importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { Copy, DEMO, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof signedIn>;
const search = await hasPgroonga(admin.db);

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !search });
  // 客户数据库没有采集环境的表，登记查册不依赖它们
  app = signedIn(buildApp({ db, today: () => '2026-12-23' }), db, 'rd_lead');
  await importLibrary(db, readLibrary(DEMO));
});
afterEach(async () => {
  await db.delete(schema.customerRegisterChecks);
});
afterAll(async () => {
  await app?.close();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const NOTE = '仅供内部参考的备注';
const check = { statusLight: 'WHITE', registerName: '示例登记簿', queryRef: 'Q-001', checkedBy: '示例查册人', checkedOn: '2026-12-20', note: NOTE };
const call = async (method: 'GET' | 'PUT' | 'DELETE', path: string, payload?: object) => {
  const r = await app.inject({ method, url: `/api/${path}`, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
const get = async <K extends keyof Api>(_kind: K, path: string): Promise<Api[K]> => {
  const { status, body } = await call('GET', path);
  expect(status).toBe(200);
  return body;
};
const put = async (docId: string, country: string, change: object = {}) =>
  expect(await call('PUT', `patents/${docId}/customer-checks/${country}`, { ...check, ...change })).toEqual({ status: 200, body: {} });
const right = async (docId: string, country: string) => (await get('patent', `patents/${docId}`)).rights.find((r) => r.country === country)!;
const expired = async () => (await get('expired', 'patents/expired')).flatMap((f) => f.patents.map((p) => [p.docId, p.country, p.reason]));
const KR = 'KR1020900000002';
const slot = 'domain=demo-hinge&slot=pin_joint';
/** 产品方已查册 KR 件失效 */
const withVerified = async (use: () => Promise<void>) => {
  const copy = new Copy();
  try {
    copy.edit(`${FAMILY}/${KR}.yaml`, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true, checked_by: '产品方', checked_on: '2026-12-01' }); });
    await importLibrary(db, readLibrary(copy.root));
    await use();
  } finally {
    copy.dispose();
    await importLibrary(db, readLibrary(DEMO));
  }
};

describe('客户数据表的约束', () => {
  const row = { docId: 'US-X', country: 'US', statusLight: 'RED' as const, registerName: '登记簿', queryRef: 'Q', checkedBy: '甲', checkedOn: '2026-12-20' };
  it.each([
    ['登记簿为空', { registerName: '' }, 'customer_check_register_filled'],
    ['登记簿只有空格', { registerName: '  ' }, 'customer_check_register_filled'],
    ['查询编号为空', { queryRef: '' }, 'customer_check_query_filled'],
    ['查册人为空', { checkedBy: '' }, 'customer_check_checker_filled'],
    ['灯号不在范围内', { statusLight: 'GREEN' as never }, 'customer_check_light_valid'],
  ])('%s时拒绝写入', async (_name, change, constraint) => {
    await expect(db.insert(schema.customerRegisterChecks).values({ ...row, ...change })).rejects.toMatchObject({ cause: { constraint } });
  });
  it('同一专利和国家只有一条', async () => {
    await db.insert(schema.customerRegisterChecks).values(row);
    await expect(db.insert(schema.customerRegisterChecks).values(row)).rejects.toMatchObject({ cause: { code: '23505' } });
  });
  it('用户名不能重复', async () => {
    const user = { username: 'dup', displayName: '甲', role: 'platform_lead' as const, passwordHash: 'x' };
    await db.insert(schema.users).values(user);
    await expect(db.insert(schema.users).values(user)).rejects.toMatchObject({ cause: { code: '23505' } });
    await db.delete(schema.users).where(eq(schema.users.username, 'dup'));
  });
});

describe('登记本公司查册', () => {
  it('保存后立即生效，可以修改，撤销后恢复产品方结果', async () => {
    const before = await right(KR, 'KR');
    expect([before.customer, before.conflict]).toEqual([null, false]);
    await put(KR, 'KR');
    expect(await right(KR, 'KR')).toMatchObject({ light: 'WHITE', reason: '客户查册失效', conflict: false, customer: { registerName: '示例登记簿', queryRef: 'Q-001', note: NOTE }, product: { light: before.light, reason: before.reason } });
    await put(KR, 'KR', { statusLight: 'YELLOW', queryRef: 'Q-002', note: null });
    expect(await right(KR, 'KR')).toMatchObject({ light: 'YELLOW', reason: '客户查册存疑', customer: { queryRef: 'Q-002', note: null } });
    expect((await call('DELETE', `patents/${KR}/customer-checks/KR`, {})).status).toBe(200);
    expect(await right(KR, 'KR')).toEqual(before);
    expect((await call('DELETE', `patents/${KR}/customer-checks/KR`, {})).status).toBe(404);
  });
  it('EP 专利按生效国分别登记', async () => {
    await put('EP90000003.1', 'DE');
    const { rights } = await get('patent', 'patents/EP90000003.1');
    expect(rights.filter((r) => r.customer).map((r) => r.country)).toEqual(['DE']);
  });
  it.each([
    ['登记簿为空', { registerName: ' ' }, '请填写登记簿'],
    ['没有查询编号', { queryRef: undefined }, '请填写查询编号'],
    ['没有查册人', { checkedBy: '' }, '请填写查册人'],
    ['结论不在范围内', { statusLight: 'GREEN' }, '请选择查册结论'],
    ['日期不存在', { checkedOn: '2026-02-30' }, '查册日期须为 YYYY-MM-DD'],
  ])('%s时说明原因，不保存', async (_name, change, message) => {
    expect(await call('PUT', `patents/${KR}/customer-checks/KR`, { ...check, ...change })).toEqual({ status: 400, body: { message } });
    expect((await right(KR, 'KR')).customer).toBeNull();
  });
  it('专利不存在，或在该国没有法律状态时，不能登记', async () => {
    expect((await call('PUT', 'patents/US1/customer-checks/US', check)).status).toBe(404);
    expect((await call('PUT', `patents/${KR}/customer-checks/US`, check)).status).toBe(404);
    expect(await db.select().from(schema.customerRegisterChecks)).toEqual([]);
  });
});

describe('灯号在各处一致', () => {
  it('客户查得失效的，列入已失效，其他列表不再列出，也不比对', async () => {
    expect(await expired()).toEqual([]);
    await put('US90000001', 'US');
    expect(await expired()).toEqual([['US90000001', 'US', '客户查册失效']]);
    expect((await get('patents', `patents?${slot}&countries=US`)).families).toEqual([]);
    const query = { domain: 'demo-hinge', countries: ['US'], on: '2026-12-23' };
    expect((await findPatents(db, { ...query, slots: ['pin_joint'] })).patents).toEqual([]);
    const { structures } = await findStructures(db, { ...query, slot: 'pin_joint' });
    expect(structures[0]!.results.map((r) => [r.reason, r.comparison])).toEqual([['客户查册失效', null]]);
    const [group] = await get('status', 'status?countries=US');
    expect(group!.patents.find((p) => p.docId === 'US90000001')!.lights.US).toEqual({ light: 'WHITE', reason: '客户查册失效' });
    expect((await get('patent', 'patents/US90000001')).members.find((m) => m.country === 'US')!.light).toBe('WHITE');
  });
  it('客户查得有效：已授权且已拆解的显示红灯，没有拆解的仍是黄灯', async () => {
    await put('US90000001', 'US', { statusLight: 'RED' });
    await put('CN209000000005', 'CN', { statusLight: 'RED' });
    expect(await right('US90000001', 'US')).toMatchObject({ light: 'RED', reason: '客户查册有效' });
    expect(await right('CN209000000005', 'CN')).toMatchObject({ light: 'YELLOW', reason: '已授权，未拆解' });
  });
  it('与产品方查册不一致时显示黄灯，给出两份结论，不再列入已失效；一致时照旧', async () => {
    await withVerified(async () => {
      expect(await expired()).toEqual([[KR, 'KR', '已查册失效']]);
      await put(KR, 'KR', { statusLight: 'RED' });
      expect(await right(KR, 'KR')).toMatchObject({
        light: 'YELLOW', reason: '查册结论不一致', conflict: true,
        product: { light: 'WHITE', reason: '已查册失效' }, checkedBy: '产品方', customer: { statusLight: 'RED', checkedBy: '示例查册人' },
      });
      expect(await expired()).toEqual([]);
      expect((await get('patents', `patents?${slot}&countries=KR`)).families.flatMap((f) => f.patents.map((p) => p.reason))).toEqual(['查册结论不一致']);
      await put(KR, 'KR');
      expect(await expired()).toEqual([[KR, 'KR', '已查册失效']]);
    });
  });
  it('登记簿、编号、查册人和备注只在专利页给出', async () => {
    await put('US90000001', 'US', { statusLight: 'RED' });
    const query = { domain: 'demo-hinge', countries: ['US'], on: '2026-12-23' };
    const others = [
      await call('GET', `patents?${slot}&countries=US`), await call('GET', `slot?${slot}&countries=US`), await call('GET', 'status?countries=US'),
      await findPatents(db, { ...query, slots: ['pin_joint'] }), await findStructures(db, { ...query, slot: 'pin_joint' }),
      ...(search ? [await call('GET', 'search?q=leaves')] : []),
    ].map((x) => JSON.stringify(x));
    for (const text of others) {
      expect(text).toContain('客户查册有效');
      for (const secret of [NOTE, check.registerName, check.queryRef, check.checkedBy]) expect(text).not.toContain(secret);
    }
  });
});

it('重新导入知识后，账号、报告的错误和客户查册都原样保留，知识包里已没有的专利也一样', async () => {
  await db.insert(schema.users).values({ username: 'lead', displayName: '示例账号', role: 'rd_lead', passwordHash: 'x' });
  await db.insert(schema.errorReports).values({ targetType: 'patent', targetId: KR, description: '示例错误', reportedBy: 'lead', reportedOn: '2026-12-20', status: 'open' });
  await put(KR, 'KR', { statusLight: 'RED' });
  await db.insert(schema.customerRegisterChecks).values({ ...check, statusLight: 'WHITE', docId: 'US-REMOVED', country: 'US' });
  const all = async () => [
    await db.select().from(schema.users).orderBy(schema.users.id), await db.select().from(schema.errorReports),
    await db.select().from(schema.customerRegisterChecks).orderBy(schema.customerRegisterChecks.docId),
  ];
  const before = await all();
  // 调接口用的账号也在里面
  expect(before.map((rows) => rows.length)).toEqual([2, 1, 2]);
  await importLibrary(db, readLibrary(DEMO));
  expect(await all()).toEqual(before);
  await withVerified(async () => {
    expect(await all()).toEqual(before);
    expect((await right(KR, 'KR')).conflict).toBe(true);
  });
  expect(await all()).toEqual(before);
});
