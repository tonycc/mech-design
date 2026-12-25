import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, connect, type Db, findPatents, findStructures, hasPgroonga, migrateAll, schema } from '@mech-design/server';
import { importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { Copy, DEMO, DOMAIN, FAMILY } from '../library.ts';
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

describe('专利换编号后', () => {
  const [US, OLD, EP, EP_OLD] = ['US90000001', 'US9000001B2', 'EP90000003.1', 'EP9000003A1'];
  /** 导入一份知识库，其中几件专利改用别的编号；edit 另改记录 */
  const numbered = async (ids: Record<string, string>, edit?: (copy: Copy) => void) => {
    const copy = new Copy();
    try {
      edit?.(copy);
      for (const [from, to] of Object.entries(ids)) {
        for (const end of ['.yaml', '.text.json']) {
          copy.edit(`${FAMILY}/${from}${end}`, (d) => { d.doc_id = to; });
          renameSync(copy.path(`${FAMILY}/${from}${end}`), copy.path(`${FAMILY}/${to}${end}`));
        }
        const knowledge = `${DOMAIN}/records/knowledge/basics.yaml`;
        copy.write(knowledge, readFileSync(copy.path(knowledge), 'utf8').replaceAll(`${from}#`, `${to}#`));
        // 同族清单、母案和知识的来源都引用这个编号
        const { members } = parse(readFileSync(copy.path(`${FAMILY}/family.yaml`), 'utf8')) as { members: string[] };
        for (const file of [...members.filter((m) => m !== from), 'family']) {
          const path = `${FAMILY}/${file}.yaml`;
          copy.write(path, readFileSync(copy.path(path), 'utf8').replaceAll(new RegExp(`(?<![\\w.])${from}(?![\\w])`, 'g'), to));
        }
      }
      await importLibrary(db, readLibrary(copy.root));
    } finally {
      copy.dispose();
    }
  };
  const verified = (id: string, light: string) => (copy: Copy) =>
    void copy.edit(`${FAMILY}/${id}.yaml`, (d) => { Object.assign(d.rights[0], { status_light: light, official_register_verified: true, checked_by: '产品方', checked_on: '2026-12-01' }); });
  const rows = () => db.select().from(schema.customerRegisterChecks).orderBy(schema.customerRegisterChecks.docId, schema.customerRegisterChecks.country);
  const add = (docId: string, country: string, change: Partial<typeof schema.customerRegisterChecks.$inferInsert> = {}) =>
    db.insert(schema.customerRegisterChecks).values({ ...check, statusLight: 'WHITE', docId, country, ...change });
  const unsettled = async () => (await get('unsettledChecks', 'customer-checks/unsettled')).map((c) => [c.docId, c.country, c.statusLight, c.problem, c.patents.map((p) => p.docId)]);
  const revoke = (docId: string, country: string) => call('DELETE', `customer-checks/unsettled/${docId}/${country}`, {});
  const lights = async (docId: string, country: string) => { const r = await right(docId, country); return [r.light, r.reason, r.conflict]; };
  /** 旧编号同时出现在另一件的公开号里；记录检查会拦下，这里直接改库 */
  const alsoIn = (docId: string, publication: string) => db.update(schema.patentDocuments).set({ publications: sql`publications || ${JSON.stringify([publication])}::jsonb` }).where(eq(schema.patentDocuments.docId, docId));
  /** 所有用到灯号的地方 */
  const everywhere = async (from = '', to = '') => {
    const query = { domain: 'demo-hinge', countries: ['US', 'KR', 'DE'], on: '2026-12-23' };
    const strip = ({ rights }: Api['patent']) => rights.map(({ customer, ...r }) => ({ ...r, customer: customer && { ...customer, docId: '' } }));
    const id = (await db.$count(schema.patentDocuments, eq(schema.patentDocuments.docId, US))) ? US : OLD;
    const all = [
      await get('patents', `patents?${slot}&countries=US,KR,DE`), await get('slot', `slot?${slot}&countries=US,KR,DE`), await get('expired', 'patents/expired'), await get('status', 'status?countries=US,KR,DE'),
      await get('structure', 'structures/ST-DEMO-001?countries=US,KR,DE'), strip(await get('patent', `patents/${id}`)), (await get('patent', `patents/${id}`)).members,
      await findPatents(db, { ...query, slots: ['pin_joint'] }), await findStructures(db, { ...query, slot: 'pin_joint' }),
      ...(search ? [(await get('search', 'search?q=leaves')).families.map((f) => f.patents.map((p) => [p.patent.docId, p.rights]))] : []),
    ];
    // 知识的来源写着专利编号，换编号时随之改变，与灯号无关
    const text = JSON.stringify(all, (k, v: unknown) => (k === 'sources' || k === 'contentHash' ? undefined : v));
    return JSON.parse(from ? text.replaceAll(`"docId":"${from}"`, `"docId":"${to}"`).replaceAll(`["${from}"`, `["${to}"`) : text) as unknown;
  };
  beforeEach(() => numbered({ [US]: OLD }));
  afterEach(() => importLibrary(db, readLibrary(DEMO)).then(() => {}));

  it.each(['WHITE', 'YELLOW', 'RED'] as const)('原来登记的“%s”仍然生效，各处的灯号和清单与换编号前相同，查册记录逐行不变', async (statusLight) => {
    await put(OLD, 'US', { statusLight });
    const [before, stored] = [await everywhere(OLD, US), await rows()];
    expect(JSON.stringify(before)).toContain('客户查册');
    await importLibrary(db, readLibrary(DEMO));
    expect(await everywhere()).toEqual(before);
    expect(await rows()).toEqual(stored);
    expect(await unsettled()).toEqual([]);
  });
  it('产品方已查册的，照旧比较两份结论', async () => {
    await numbered({ [US]: OLD }, verified(US, 'WHITE'));
    await put(OLD, 'US', { statusLight: 'RED' });
    await numbered({}, verified(US, 'WHITE'));
    expect(await lights(US, 'US')).toEqual(['YELLOW', '查册结论不一致', true]);
    expect(await expired()).toEqual([]);
  });
  it('修改作用在原来那一条上，不多出一条；换回原来的编号仍然生效，可以撤销', async () => {
    await put(OLD, 'US');
    await importLibrary(db, readLibrary(DEMO));
    await put(US, 'US', { statusLight: 'YELLOW', queryRef: 'Q-002' });
    expect((await rows()).map((r) => [r.docId, r.statusLight, r.queryRef])).toEqual([[OLD, 'YELLOW', 'Q-002']]);
    expect(await lights(US, 'US')).toEqual(['YELLOW', '客户查册存疑', false]);
    await numbered({ [US]: OLD });
    expect(await lights(OLD, 'US')).toEqual(['YELLOW', '客户查册存疑', false]);
    await importLibrary(db, readLibrary(DEMO));
    expect((await call('DELETE', `patents/${US}/customer-checks/US`, {})).status).toBe(200);
    expect(await rows()).toEqual([]);
    expect(await right(US, 'US')).toMatchObject({ customer: null, reason: '已授权有效' });
    expect((await call('DELETE', `patents/${US}/customer-checks/US`, {})).status).toBe(404);
  });
  it('再次换编号，用公开号登记的仍对得上；用后来又作废的申请号登记的对不上，列出来', async () => {
    await put(OLD, 'US');
    await numbered({ [US]: 'US-NEXT' });
    expect(await lights('US-NEXT', 'US')).toEqual(['WHITE', '客户查册失效', false]);
    await db.delete(schema.customerRegisterChecks);
    await put('US-NEXT', 'US');
    await importLibrary(db, readLibrary(DEMO));
    expect(await lights(US, 'US')).toEqual(['RED', '已授权有效', false]);
    expect(await unsettled()).toEqual([['US-NEXT', 'US', 'WHITE', 'removed', []]]);
  });
  it('EP 专利按生效国分别对应', async () => {
    await numbered({ [EP]: EP_OLD });
    await put(EP_OLD, 'DE');
    await put(EP_OLD, 'FR', { statusLight: 'YELLOW' });
    await importLibrary(db, readLibrary(DEMO));
    const { rights } = await get('patent', `patents/${EP}`);
    expect(new Set(rights.map((r) => r.country)).size).toBe(rights.length);
    expect(rights.filter((r) => r.customer).map((r) => [r.country, r.reason]).sort()).toEqual([['DE', '客户查册失效'], ['FR', '客户查册存疑']]);
    await call('DELETE', `patents/${EP}/customer-checks/DE`, {});
    expect((await rows()).map((r) => [r.docId, r.country])).toEqual([[EP_OLD, 'FR']]);
  });
  it('国家不同的不对应，列出来', async () => {
    await add(OLD, 'KR');
    await add(US, 'CN');
    await importLibrary(db, readLibrary(DEMO));
    expect(await lights(US, 'US')).toEqual(['RED', '已授权有效', false]);
    expect(await lights(KR, 'KR')).toEqual(['YELLOW', '疑似失效，未查册', false]);
    expect(await unsettled()).toEqual([[US, 'CN', 'WHITE', 'no_right', [US]], [OLD, 'KR', 'WHITE', 'no_right', [US]]]);
  });

  describe('同一件有几条查册', () => {
    beforeEach(() => importLibrary(db, readLibrary(DEMO)).then(() => {}));
    it('结论相同的照常生效，不重复列出；修改后只留一条', async () => {
      await add(OLD, 'US', { checkedOn: '2026-12-21', queryRef: 'Q-OLD' });
      await add(US, 'US');
      expect(await expired()).toEqual([[US, 'US', '客户查册失效']]);
      expect(await right(US, 'US')).toMatchObject({ customer: { docId: US }, others: [{ queryRef: 'Q-OLD' }] });
      expect(await unsettled()).toEqual([]);
      await put(US, 'US', { statusLight: 'RED' });
      expect((await rows()).map((r) => [r.docId, r.statusLight])).toEqual([[US, 'RED']]);
    });
    it.each([['WHITE', 'RED'], ['RED', 'WHITE'], ['YELLOW', 'WHITE']] as const)('新编号“%s”、旧编号“%s”：显示黄灯，两条都列出，撤销一条后按另一条', async (now, before) => {
      await add(US, 'US', { statusLight: now });
      await add(OLD, 'US', { statusLight: before });
      expect(await lights(US, 'US')).toEqual(['YELLOW', '查册结论不一致', true]);
      expect(await expired()).toEqual([]);
      expect((await get('patents', `patents?${slot}&countries=US`)).families.flatMap((f) => f.patents.map((p) => p.reason))).toEqual(['查册结论不一致']);
      expect(new Set(await unsettled())).toEqual(new Set([[US, 'US', now, 'disagree', [US]], [OLD, 'US', before, 'disagree', [US]]]));
      // 两人各撤一条，只有先到的成功，不会两条都没了
      expect((await Promise.all([revoke(US, 'US'), revoke(OLD, 'US')])).map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await rows()).toHaveLength(1);
      expect(await unsettled()).toEqual([]);
      expect((await right(US, 'US')).conflict).toBe(false);
    });
    it('都是旧编号登记的（原来分开的记录并成一件），也不猜；在专利页撤销时一起撤销', async () => {
      await alsoIn(US, 'US9000001A1');
      await add(OLD, 'US');
      await add('US9000001A1', 'US', { statusLight: 'RED' });
      expect(await lights(US, 'US')).toEqual(['YELLOW', '查册结论不一致', true]);
      expect((await call('DELETE', `patents/${US}/customer-checks/US`, {})).status).toBe(200);
      expect(await rows()).toEqual([]);
      expect(await lights(US, 'US')).toEqual(['RED', '已授权有效', false]);
    });
  });

  describe('对应到多件或对应不上', () => {
    beforeEach(async () => {
      await numbered({}, verified(KR, 'WHITE'));
      await alsoIn(KR, OLD);
    });
    it('查得“失效”的不带来白灯；在专利页重新登记后，撤销旧的一条', async () => {
      await add(OLD, 'US');
      expect(await lights(US, 'US')).toEqual(['RED', '已授权有效', false]);
      expect((await right(US, 'US')).shared.map((c) => c.docId)).toEqual([OLD]);
      // 另一件在美国没有法律状态，也算对应到多件
      expect(await unsettled()).toEqual([[OLD, 'US', 'WHITE', 'several', [KR, US]]]);
      // 专利页上没有可以撤销的，也不动这一条
      expect((await call('DELETE', `patents/${US}/customer-checks/US`, {})).status).toBe(404);
      await put(US, 'US');
      expect((await rows()).map((r) => r.docId)).toEqual([US, OLD]);
      expect(await lights(US, 'US')).toEqual(['WHITE', '客户查册失效', false]);
      expect((await revoke(OLD, 'US')).status).toBe(200);
      expect((await rows()).map((r) => r.docId)).toEqual([US]);
    });
    it.each(['RED', 'YELLOW'] as const)('查得“%s”的，涉及的专利本来是白灯时改显示黄灯', async (statusLight) => {
      expect(await expired()).toEqual([[KR, 'KR', '已查册失效']]);
      await add(OLD, 'KR', { statusLight });
      expect(await lights(KR, 'KR')).toEqual(['YELLOW', '查册结论不一致', true]);
      expect(await expired()).toEqual([]);
      await revoke(OLD, 'KR');
      expect(await expired()).toEqual([[KR, 'KR', '已查册失效']]);
    });
    it('专利已移出的列出来，撤销后不再列；专利又回来的重新生效', async () => {
      await add('US-REMOVED', 'US');
      expect(await unsettled()).toEqual([['US-REMOVED', 'US', 'WHITE', 'removed', []]]);
      await numbered({ [US]: 'US-REMOVED' });
      expect(await lights('US-REMOVED', 'US')).toEqual(['WHITE', '客户查册失效', false]);
      expect(await unsettled()).toEqual([]);
      // 没有刷新的页面还列着它
      expect(await revoke('US-REMOVED', 'US')).toEqual({ status: 409, body: { message: '这条查册已经处理过，请刷新页面' } });
      await importLibrary(db, readLibrary(DEMO));
      expect((await revoke('US-REMOVED', 'US')).status).toBe(200);
      expect(await unsettled()).toEqual([]);
      expect((await revoke('US-REMOVED', 'US')).status).toBe(404);
    });
  });
});
