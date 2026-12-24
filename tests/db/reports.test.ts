import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Api, buildApp, connect, type Db, findBySymptom, findStructures, hasPgroonga, migrateAll, schema, withFetchLock } from '@mech-design/server';
import type { Role } from '@mech-design/shared';
import { correctKnowledge, importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
const search = await hasPgroonga(admin.db);
const TODAY = '2026-12-23';
const BASICS = `${DOMAIN}/records/knowledge/basics.yaml`;
const [BASELINE, FAILURE, STRUCTURE, US] = ['DK-DEMO-001', 'DK-DEMO-002', 'ST-DEMO-001', 'US90000001'];
const FAILURE_TEXT = '销轴磨损后页板下垂';
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !search, collection: true });
});
afterAll(async () => {
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});
beforeEach(async () => {
  copy = new Copy();
  await db.delete(schema.errorReports);
  await db.delete(schema.domainOverrides);
  await importLibrary(db, readLibrary(copy.root));
  const { root } = copy;
  app = buildApp({ db, collection: true, today: () => TODAY, correctKnowledge: (id, input, handler) => correctKnowledge({ db, root }, id, input, handler) });
});
afterEach(async () => {
  await app.close();
  copy.dispose();
});

const call = async (role: Role, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, on = app) => {
  const r = await signedIn(on, db, role).inject({ method, url: `/api/${path}`, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
const get = async <K extends keyof Api>(_kind: K, path: string, role: Role = 'engineer'): Promise<Api[K]> => {
  const { status, body } = await call(role, 'GET', path);
  expect([status, body.message]).toEqual([200, undefined]);
  return body;
};
const report = async (targetId: string, description = '示例：写得不对') => {
  expect(await call('engineer', 'POST', 'reports', { targetId, description })).toEqual({ status: 200, body: {} });
  return (await get('reports', 'reports'))[0]!;
};
const queue = () => get('reportsToHandle', 'reports/handling', 'platform_lead');
const text = (file = BASICS) => readFileSync(copy.path(file), 'utf8');
const known = async (id: string) => (await db.select().from(schema.designKnowledge)).find((k) => k.recordId === id)!;
/** 按“处理报错”页打开时看到的内容提交更正 */
const correct = async (reportId: number, change: object = {}) => {
  const { knowledge } = (await queue()).reports.find((r) => r.id === reportId)!.target!;
  return call('platform_lead', 'PUT', `reports/${reportId}/correction`, { statement: knowledge!.statement, conditions: knowledge!.conditions, contentHash: knowledge!.contentHash, note: '已核实', ...change });
};
const everything = async () => [text(), await db.select().from(schema.designKnowledge).orderBy(schema.designKnowledge.recordId), await db.select().from(schema.errorReports)];
/** 不成功时，文件、门户和报错都不变 */
const refused = async (run: () => Promise<{ status: number; body: { message?: string } }>, message: string, status = 400) => {
  const before = await everything();
  const result = await run();
  expect(result.body.message).toContain(message);
  expect(result.status).toBe(status);
  expect(await everything()).toEqual(before);
};

describe('报告', () => {
  it.each<Role>(['platform_lead', 'rd_lead', 'engineer'])('%s 能报告专利、设计知识和结构方案，三种角色都看得到', async (role) => {
    for (const targetId of [US, FAILURE, STRUCTURE]) expect((await call(role, 'POST', 'reports', { targetId, description: ' 示例 ' })).status).toBe(200);
    for (const reader of ['platform_lead', 'rd_lead', 'engineer'] as const) {
      expect((await get('reports', 'reports', reader)).map((r) => [r.targetId, r.description, r.reportedBy, r.reportedOn, r.status])).toEqual(
        [STRUCTURE, FAILURE, US].map((id) => [id, '示例', '测试账号', TODAY, 'open']),
      );
    }
  });
  it('类型、品类和校验值由服务端记录', async () => {
    for (const id of [US, 'CN209000000005', FAILURE, STRUCTURE]) await report(id);
    const rows = await db.select().from(schema.errorReports).orderBy(schema.errorReports.id);
    expect(rows.map((r) => [r.targetType, r.domainId])).toEqual([['patent', 'demo-hinge'], ['patent', 'demo-hinge'], ['knowledge', 'demo-hinge'], ['structure', 'demo-hinge']]);
    expect(rows.every((r) => /^[0-9a-f]{12}$/.test(r.targetHash!))).toBe(true);
  });
  it.each([
    ['报告人', { reportedBy: '别人' }], ['日期', { reportedOn: '2020-01-01' }], ['状态', { status: 'rejected' }],
  ])('不接受页面传来的%s', async (_name, extra) => {
    expect((await call('engineer', 'POST', 'reports', { targetId: US, description: '示例', ...extra })).status).toBe(400);
    expect(await get('reports', 'reports')).toEqual([]);
  });
  it('没有这条内容，或没写哪里不对时，不保存', async () => {
    expect((await call('engineer', 'POST', 'reports', { targetId: 'NONE', description: '示例' })).status).toBe(404);
    expect(await call('engineer', 'POST', 'reports', { targetId: US, description: '  ' })).toEqual({ status: 400, body: { message: '请写明哪里不对' } });
    expect(await get('reports', 'reports')).toEqual([]);
  });
  it('待办里有待处理的报错，处理后移出', async () => {
    const { id } = await report(US);
    expect((await get('todo', 'todo', 'platform_lead')).reports).toMatchObject([{ id, targetId: US, reportedBy: '测试账号', reportedOn: TODAY }]);
    await call('platform_lead', 'PUT', `reports/${id}`, { result: 'rejected', note: '示例' });
    expect((await get('todo', 'todo', 'platform_lead')).reports).toEqual([]);
  });
});

describe('处理', () => {
  it('说明不是错误，或转去修改记录：记下处理人、日期和回复，报告人看得到', async () => {
    const [a, b] = [await report(US), await report(FAILURE)];
    expect((await call('platform_lead', 'PUT', `reports/${a.id}`, { result: 'transferred', note: '已改' })).status).toBe(200);
    expect((await call('platform_lead', 'PUT', `reports/${b.id}`, { result: 'rejected', note: '原文如此' })).status).toBe(200);
    expect(await get('reports', 'reports')).toMatchObject([
      { id: b.id, status: 'rejected', resolutionNote: '原文如此', resolvedBy: '测试账号', resolvedOn: TODAY }, { id: a.id, status: 'transferred' },
    ]);
  });
  it('没有回复、结果不对、没有这条时不保存；不能只改状态冒充更正', async () => {
    const { id } = await report(FAILURE);
    await refused(() => call('platform_lead', 'PUT', `reports/${id}`, { result: 'rejected', note: ' ' }), '请填写回复');
    await refused(() => call('platform_lead', 'PUT', `reports/${id}`, { result: 'corrected', note: '示例' }), '请选择结果');
    await refused(() => call('platform_lead', 'PUT', 'reports/2147483647', { result: 'rejected', note: '示例' }), '没有找到', 404);
    await refused(() => call('platform_lead', 'PUT', 'reports/2147483647/correction', { statement: '新', conditions: '新', note: '示例', contentHash: 'x' }), '没有找到', 404);
  });
  it('两个人同时处理同一条，只有一个成功，更正与回复之间也一样', async () => {
    const reply = (id: number) => call('platform_lead', 'PUT', `reports/${id}`, { result: 'rejected', note: '示例' });
    const first = await report(US);
    const both = await Promise.all([reply(first.id), reply(first.id)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const { id } = await report(FAILURE);
    const before = text();
    const mixed = await Promise.all([correct(id, { statement: '更正后的结论' }), reply(id)]);
    expect(mixed.map((r) => r.status).sort()).toEqual([200, 409]);
    const corrected = mixed[0]!.status === 200;
    expect([text() !== before, (await known(FAILURE)).statement === '更正后的结论', (await get('reports', 'reports'))[0]!.status === 'corrected']).toEqual([corrected, corrected, corrected]);
    await refused(() => reply(id), '已由测试账号处理', 409);
  });
  it('报告后内容改过的有提示，只是核对过的不算；已移除的也照常列出', async () => {
    await report(US);
    await report(FAILURE);
    const state = async () => Object.fromEntries((await queue()).reports.map((r) => [r.targetId, r.target ? r.changed : null]));
    expect(await state()).toEqual({ [US]: false, [FAILURE]: false });
    copy.edit(BASICS, (d) => { d.knowledge[1].reviewed_by = '示例'; });
    await importLibrary(db, readLibrary(copy.root));
    expect(await state()).toEqual({ [US]: false, [FAILURE]: false });
    // 只改要件对应的标准用语，权利要求的校验值不变，也要认得出来
    copy.edit(`${FAMILY}/${US}.yaml`, (d) => { d.independent_claims[0].elements[1].structure_terms.pop(); });
    copy.edit(BASICS, (d) => { d.knowledge.pop(); }).edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { for (const s of d.knowledge) s.related_records = []; })
      .edit(`${FAMILY}/family.yaml`, (d) => { d.symptom_tags = []; });
    await importLibrary(db, readLibrary(copy.root));
    expect(await state()).toEqual({ [US]: true, [FAILURE]: null });
  });
});

describe('更正设计知识', () => {
  it('保存后立即生效：只改那几处文字，清掉核对人，报错标为已更正', async () => {
    copy.write(BASICS, text().replace(`statement: "${FAILURE_TEXT}"`, `statement: "${FAILURE_TEXT}"   # 注释`).replace(/reviewed_by: null\n$/, 'reviewed_by: "示例核对人"  # 核对\n'));
    await importLibrary(db, readLibrary(copy.root));
    const { id } = await report(FAILURE);
    const before = text();
    expect(await correct(id, { statement: '销轴磨损后，页板会下垂' })).toEqual({ status: 200, body: {} });
    expect(text()).toBe(before.replace(FAILURE_TEXT, '销轴磨损后，页板会下垂').replace('"示例核对人"', 'null'));
    expect((await get('knowledge', 'knowledge')).find((k) => k.recordId === FAILURE)).toMatchObject({ statement: '销轴磨损后，页板会下垂', conditions: '虚构示例', reviewedBy: null });
    expect((await get('reports', 'reports'))[0]).toMatchObject({ status: 'corrected', resolutionNote: '已核实', resolvedBy: '测试账号', resolvedOn: TODAY });
  });
  it('没有改动、结论与数值矛盾、内容刚被改过、不是设计知识时拒绝', async () => {
    const { id } = await report(BASELINE);
    await refused(() => correct(id), '都没有改动');
    await refused(() => correct(id, { statement: ' 销轴与孔的间隙 ' }), '都没有改动');
    await refused(() => correct(id, { statement: '销轴与孔的间隙为 0.08 mm' }), '与这条知识的数值 0.05 mm 不一致');
    await refused(() => correct(id, { statement: '新结论', contentHash: '000000000000' }), '刚刚改过');
    for (const target of [US, STRUCTURE]) {
      const other = await report(target);
      await refused(() => call('platform_lead', 'PUT', `reports/${other.id}/correction`, { statement: '新', conditions: '新', note: '示例', contentHash: 'x' }), '只能更正设计知识');
    }
    expect((await correct(id, { statement: '销轴与孔的间隙为 0.05 mm' })).status).toBe(200);
  });
  it('记录不合格，或正在抓取时，不保存', async () => {
    const { id } = await report(FAILURE);
    await withFetchLock(db, () => refused(() => correct(id, { statement: '新结论' }), '正在抓取或改动记录'));
    copy.edit(`${FAMILY}/${US}.yaml`, (d) => { d.total_claims_count = 4; });
    await refused(() => correct(id, { statement: '新结论' }), '权利要求总数应为 5');
  });
  it('发布失败时，文件、门户和报错都还原；排除后再保存就成功', async () => {
    const { id } = await report(FAILURE);
    await db.execute(sql.raw(`create function fail_import() returns trigger language plpgsql as $$ begin raise exception '模拟导入失败'; end $$;
      create trigger fail_import before insert on domain_vocabularies execute function fail_import()`));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await refused(() => correct(id, { statement: '新结论' }), '没有发布成功，记录和报错都没有改动');
    } finally {
      quiet.mockRestore();
      await db.execute(sql.raw('drop trigger fail_import on domain_vocabularies; drop function fail_import()'));
    }
    expect((await correct(id, { statement: '新结论' })).status).toBe(200);
  });
  it('上次写好文件后中断的，再保存一次就补上；文件被别人改过的，发布后请人重新核对', async () => {
    const { id } = await report(FAILURE);
    const original = text();
    copy.write(BASICS, original.replace(FAILURE_TEXT, '别人改的'));
    expect((await correct(id, { statement: '新结论' })).body.message).toContain('刚刚才发布');
    expect([(await known(FAILURE)).statement, (await get('reports', 'reports'))[0]!.status]).toEqual(['别人改的', 'open']);
    copy.write(BASICS, original.replace(FAILURE_TEXT, '新结论'));
    expect((await correct(id, { statement: '新结论' })).status).toBe(200);
    expect([(await known(FAILURE)).statement, (await get('reports', 'reports'))[0]!.status]).toEqual(['新结论', 'corrected']);
  });
});

describe('停用设计知识', () => {
  const state = (id: string, enabled: boolean, on = app) => call('rd_lead', 'PUT', `knowledge/${id}/state`, { enabled }, on);
  const slot = 'domain=demo-hinge&slot=pin_joint';
  const paths = ['catalog', 'knowledge', `slot?${slot}`, `slot?${slot}&countries=US`, `structures/${STRUCTURE}`, `structures/${STRUCTURE}?countries=US`, `patents?${slot}&countries=US`, `patents/${US}`, `failures?q=${encodeURIComponent('下垂')}`, ...(search ? [`search?q=${encodeURIComponent('页板')}`] : [])];

  it('停用后所有查询都不再返回，恢复后与原来一样', async () => {
    const all = () => Promise.all(paths.map((p) => call('engineer', 'GET', p)));
    const place = { domain: 'demo-hinge', countries: ['US'], on: TODAY };
    const direct = async () => [await findBySymptom(db, { ...place, symptom: 'leaf_sagging' }), await findStructures(db, { ...place, slot: 'pin_joint' })];
    const before = await all();
    const directBefore = await direct();
    // 先确认这些查询原本都会带出它，下面的检查才有意义
    expect(before.map((r) => r.status)).toEqual(before.map(() => 200));
    const withIt = paths.filter((_, i) => JSON.stringify(before[i]!.body).includes(FAILURE_TEXT));
    expect(withIt).toEqual(paths.filter((p) => !p.startsWith('patents') && p !== 'catalog'));
    expect(directBefore.map((r) => JSON.stringify(r).includes(FAILURE_TEXT))).toEqual([true, true]);

    expect(await state(FAILURE, false)).toEqual({ status: 200, body: {} });
    for (const [i, r] of (await all()).entries()) expect([paths[i], r.status, JSON.stringify(r.body).includes(FAILURE_TEXT)]).toEqual([paths[i], 200, false]);
    expect((await direct()).map((r) => JSON.stringify(r).includes(FAILURE_TEXT))).toEqual([false, false]);
    expect((await get('catalog', 'catalog')).knowledge.find((k) => k.kind === 'failure_mode')!.n).toBe(0);

    expect(await state(FAILURE, true)).toEqual({ status: 200, body: {} });
    expect(await all()).toEqual(before);
    expect(await direct()).toEqual(directBefore);
  });
  it('只有研发负责人看得到已停用的，写明停用人和日期；重复停用不改原来的', async () => {
    await state(FAILURE, false);
    await db.update(schema.domainOverrides).set({ setBy: '第一个人' });
    await state(FAILURE, false);
    const find = async (role: Role) => (await get('knowledge', 'knowledge', role)).find((k) => k.recordId === FAILURE);
    expect((await find('rd_lead'))!.disabled).toEqual({ by: '第一个人', on: TODAY });
    expect([await find('engineer'), await find('platform_lead')]).toEqual([undefined, undefined]);
    expect((await get('knowledge', 'knowledge', 'rd_lead')).find((k) => k.recordId === BASELINE)!.disabled).toBeNull();
  });
  it('结构方案引用的知识停用后，结构和比对结果照常，另写明停用的是哪一类', async () => {
    const path = `structures/${STRUCTURE}?countries=US`;
    const before = await get('structure', path);
    await state(FAILURE, false);
    const after = await get('structure', path);
    expect([after.related, after.disabledKinds, after.results]).toEqual([[], ['failure_mode'], before.results]);
    const { risks } = await get('slot', `slot?${slot}&countries=US`);
    expect(risks!.structures.map((s) => [s.structure.recordId, s.related.map((k) => k.recordId), s.disabledKinds])).toEqual([
      [STRUCTURE, [], ['failure_mode']], ['ST-DEMO-002', [BASELINE], ['failure_mode']], ['ST-DEMO-003', [BASELINE], ['failure_mode']],
    ]);
  });
  it('专利和结构方案不能停用，不存在的找不到，都不留记录', async () => {
    expect(await state(US, false)).toEqual({ status: 400, body: { message: '专利不能停用，有错误请报告' } });
    expect((await state(STRUCTURE, false)).body.message).toContain('结构方案不能停用');
    expect((await state('NONE', false)).status).toBe(404);
    expect((await state('NONE', true)).status).toBe(404);
    expect(await db.select().from(schema.domainOverrides)).toEqual([]);
  });
  it('平台负责人和工程师不能停用，也不能恢复', async () => {
    await state(FAILURE, false);
    for (const role of ['platform_lead', 'engineer'] as const) expect((await call(role, 'PUT', `knowledge/${FAILURE}/state`, { enabled: true })).status).toBe(403);
    expect(await db.select().from(schema.domainOverrides)).toHaveLength(1);
  });
});

it('客户环境能报告、回复和停用，没有更正；重新导入后都还在', async () => {
  const customer = buildApp({ db, today: () => TODAY, correctKnowledge: () => Promise.reject(new Error('不应调用')) });
  try {
    expect((await call('engineer', 'POST', 'reports', { targetId: FAILURE, description: '示例' }, customer)).status).toBe(200);
    const { body } = await call('platform_lead', 'GET', 'reports/handling', undefined, customer);
    expect(body.canCorrect).toBe(false);
    const { id } = body.reports[0];
    expect((await call('platform_lead', 'PUT', `reports/${id}/correction`, { statement: '新', conditions: '新', note: '示例', contentHash: 'x' }, customer)).status).toBe(404);
    expect((await call('platform_lead', 'PUT', `reports/${id}`, { result: 'transferred', note: '已转给产品方' }, customer)).status).toBe(200);
    expect((await call('rd_lead', 'PUT', `knowledge/${FAILURE}/state`, { enabled: false }, customer)).status).toBe(200);
    const kept = async () => [await db.select().from(schema.errorReports), await db.select().from(schema.domainOverrides)];
    const before = await kept();
    expect(before.map((rows) => rows.length)).toEqual([1, 1]);
    await importLibrary(db, readLibrary(copy.root));
    expect(await kept()).toEqual(before);
    // 知识包里去掉这一条后再导入，停用记录仍在，也仍能恢复
    copy.edit(BASICS, (d) => { d.knowledge.pop(); }).edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { for (const s of d.knowledge) s.related_records = []; });
    await importLibrary(db, readLibrary(copy.root));
    expect(await kept()).toEqual(before);
    expect((await call('rd_lead', 'PUT', `knowledge/${FAILURE}/state`, { enabled: true }, customer)).status).toBe(200);
  } finally {
    await customer.close();
  }
});

it.each([
  ['状态不在范围内', { status: 'done' as never, resolutionNote: '示例', resolvedBy: '甲', resolvedOn: TODAY }, 'error_report_status_valid'],
  ['处理过却没有处理人', { status: 'rejected' as const, resolutionNote: '示例', resolvedOn: TODAY }, 'error_report_resolution_complete'],
  ['待处理却有回复', { resolutionNote: '示例' }, 'error_report_resolution_complete'],
])('%s时拒绝写入', async (_name, change, constraint) => {
  const row = { targetType: 'patent' as const, targetId: US, description: '示例', reportedBy: '甲', reportedOn: TODAY, status: 'open' as const };
  await expect(db.insert(schema.errorReports).values({ ...row, ...change })).rejects.toMatchObject({ cause: { constraint } });
});
