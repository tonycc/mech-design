import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, buildApp, connect, type Db, hasPgroonga, migrateAll } from '@mech-design/server';
import { readLibrary, replaceLibrary } from '@mech-design/wiki-compiler';
import { addLibrary, Copy, DEMO, FAMILY, noSamples, SAMPLES } from '../library.ts';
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
  app = signedIn(buildApp({ db, today: () => '2026-12-23' }), db, 'engineer');
  await replaceLibrary(db, readLibrary(DEMO));
});
it('空闲连接被数据库断开后，门户不退出，下次查询照常', async () => {
  await get('catalog', 'catalog');
  await admin.db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${name}`);
  await new Promise((r) => setTimeout(r, 200));
  await get('catalog', 'catalog');
});
afterAll(async () => {
  await app?.close();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const ask = async (path: string, query: Record<string, string> = {}) => {
  const r = await app.inject({ url: `/api/${path}`, query });
  return { status: r.statusCode, body: r.json() };
};
const get = async <K extends keyof Api>(_kind: K, path: string, query: Record<string, string> = {}): Promise<Api[K]> => {
  const { status, body } = await ask(path, query);
  expect([status, body.message]).toEqual([200, undefined]);
  return body;
};
/** 换一份改过的知识库，用完恢复 */
const using = async (change: (c: Copy) => void, use: () => Promise<void>) => {
  const copy = new Copy(db);
  try {
    change(copy);
    await copy.save();
    await use();
  } finally {
    copy.dispose();
    await replaceLibrary(db, readLibrary(DEMO));
  }
};
const white = (c: Copy) => c.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true, checked_by: '示例', checked_on: '2026-12-01' }); });

describe('门户接口', () => {
  it('目录给出家族、结构、用语和现象的中文名，设计知识按类型计数，不含结构方案', async () => {
    const { families, structures, symptoms, terms, knowledge } = await get('catalog', 'catalog');
    expect(families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
    expect(structures.map((s) => s.recordId)).toEqual(['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']);
    expect(symptoms).toEqual([{ id: 'leaf_sagging', name: '页板下垂' }]);
    expect(terms).toContainEqual({ id: 'tapered_pin_end', shortName: '锥度端部', confirmed: true });
    expect(knowledge.map((k) => k.kind)).not.toContain('structure');
    const list = await get('knowledge', 'knowledge');
    expect(list.map((k) => k.kind)).not.toContain('structure');
    expect(list.length).toBe(knowledge.reduce((n, k) => n + k.n, 0));
  });
  it('设计知识的来源写成公开号，能连到专利和权利要求', async () => {
    const list = await get('knowledge', 'knowledge');
    expect(list.find((k) => k.recordId === 'DK-DEMO-002')!.links).toEqual([{ docId: 'US90000001', claimNo: 2, label: 'US9000001B2 权利要求 2' }]);
  });
  it('全部结构：须先选地区；写明各国库里有几件', async () => {
    expect((await ask('structures')).body.message).toBe('请先选择生产地或销售地');
    const after = await get('structures', 'structures', { countries: 'US,JP' });
    expect(after.stock.map((s) => [s.country, s.patents])).toEqual([['US', 1], ['JP', 0]]);
    expect(after.structures.map((s) => s.structure.recordId)).toEqual(['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']);
    expect(after.structures.flatMap((s) => s.results.map((r) => r.country))).toContain('US');
  });
  it('一种结构：没选地区时 results 是 null', async () => {
    const before = await get('structure', 'structures/ST-DEMO-001', {});
    expect([before.structure.statement.length > 0, before.results, before.stock]).toEqual([true, null, []]);
    const after = await get('structure', 'structures/ST-DEMO-001', { countries: 'US,JP' });
    expect(after.results!.map((r) => r.country)).toContain('US');
    expect(after.stock.map((s) => [s.country, s.patents])).toEqual([['US', 1], ['JP', 0]]);
    expect(after.includes).toEqual([{ name: '销轴连接页板', parts: ['光轴销', '弹簧销'] }]);
    expect((await ask('structures/DK-DEMO-002')).status).toBe(404);
  });
  it('专利：技术特征与原文逐条对应，用语显示名称；没有拆解的只有原文', async () => {
    const us = await get('patent', 'patents/US90000001');
    const first = us.claims.find((c) => c.claimNo === 1)!;
    expect(first.elements!.length).toBeGreaterThan(0);
    expect(first.elements!.every((e) => e.quote && e.feature)).toBe(true);
    expect(first.elements!.flatMap((e) => e.terms)).toContain('两片页板');
    expect(us.members.map((m) => m.country).sort()).toEqual(['CN', 'DE', 'EP', 'KR', 'US']);
    const de = await get('patent', 'patents/DE209000000004');
    expect(de.claims.length).toBeGreaterThan(0);
    expect(de.claims.every((c) => !c.elements?.length && c.text)).toBe(true);
    expect((await ask('patents/US1')).status).toBe(404);
  });
  it('打开家族时，优先看已拆解技术特征的那件', async () => {
    const { docId } = await get('family', 'families/FAM-DEMO');
    expect((await get('patent', `patents/${docId}`)).claims.some((c) => c.elements?.length)).toBe(true);
    expect((await ask('families/FAM-NONE')).status).toBe(404);
  });
  it('按国家列出全部专利：外观设计只给件数；0 件的国家仍写明；每个家族附摘要，没有的用原文代替', async () => {
    const { families, total, stock } = await get('patents', 'patents', { countries: 'US,CN' });
    expect([families.map((f) => [f.patents.map((p) => p.country), f.designs]), total]).toEqual([[[['US'], 1]], 1]);
    expect(stock.map((s) => [s.country, s.patents, s.addedOn !== null])).toEqual([['US', 1, true], ['CN', 0, false]]);
    expect(families[0]!.summary).toMatchObject({ text: null, claims: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('A hinge comprising') })]) });
    expect(await get('patents', 'patents', { countries: 'JP' })).toEqual({ families: [], total: 0, stock: [{ country: 'JP', patents: 0, addedOn: null }] });
    expect((await ask('patents')).body.message).toBe('请先选择生产地或销售地');
  });
  it('已确认失效的只在单独一页列出', async () => {
    expect(await get('expired', 'patents/expired')).toEqual({ families: [], total: 0 });
    await using(white, async () => {
      expect((await get('expired', 'patents/expired')).families.flatMap((f) => f.patents.map((p) => [p.country, p.light]))).toEqual([['KR', 'WHITE']]);
      expect((await get('patents', 'patents', { countries: 'KR' })).families).toEqual([]);
    });
  });
  it('已授权但未拆解的专利显示黄灯，注明“已授权，未拆解”', async () => {
    // 样板里已授权未拆解的 CN 是外观设计，门户不列，改用未拆解的 DE 实用新型
    const granted = (c: Copy) => c.edit(`${FAMILY}/DE209000000004.yaml`, (d) => { Object.assign(d.rights[0], { public_source_status: 'GRANTED_ACTIVE', status_light: 'RED' }); });
    await using(granted, async () => {
      const { families } = await get('patents', 'patents', { countries: 'DE' });
      const de = families.flatMap((f) => f.patents).find((p) => p.docId === 'DE209000000004');
      expect([de?.light, de?.reason]).toEqual(['YELLOW', '已授权，未拆解']);
      const status = await get('status', 'status', { countries: 'DE' });
      expect(status.find((p) => p.docId === 'DE209000000004')!.lights.DE).toMatchObject({ light: 'YELLOW', reason: '已授权，未拆解' });
    });
  });
  it('各国法律状态：EP 按生效国显示', async () => {
    const list = await get('status', 'status', { countries: 'US,DE' });
    const lights = Object.fromEntries(list.map((p) => [p.docId, Object.keys(p.lights)]));
    expect(lights.US90000001).toEqual(['US']);
    expect(Object.values(lights).flat()).toContain('DE');
  });
  it('从现象查到失效模式、涉及的结构和专利', async () => {
    const hit = await get('failures', 'failures', { q: '下垂' });
    expect(hit.failureModes.map((k) => k.recordId)).toEqual(['DK-DEMO-002']);
    expect(hit.failureModes[0]!.structures.length).toBeGreaterThan(0);
    expect(hit.families.length).toBe(1);
    expect(await get('failures', 'failures', { q: '不存在的现象' })).toEqual({ failureModes: [], families: [] });
  });
  it('输入有误时说明原因；程序出错不把细节交给页面', async () => {
    expect(await ask('patents', { countries: 'EP' })).toEqual({ status: 400, body: { message: 'EP 是地区局代码，不是国家，须写具体国家' } });
    expect((await ask('search', { q: '字'.repeat(201) })).body.message).toBe('最多输入 200 个字');
    expect((await ask('none')).status).toBe(404);
  });
});

describe.runIf(search)('门户搜索', () => {
  it('中、韩、英文都能找到同一家族，并给出命中处的原文', async () => {
    for (const q of ['页板', 'leaves', '핀']) {
      const { families, highlight } = await get('search', 'search', { q });
      expect([q, families.map((f) => f.familyId)]).toEqual([q, ['FAM-DEMO']]);
      expect(highlight.length).toBeGreaterThan(0);
    }
    const { families } = await get('search', 'search', { q: 'leaves' });
    expect(families[0]!.patents.find((p) => p.patent.docId === 'US90000001')!.excerpt).toMatchObject({ in: 'claim', claimNo: 1, text: expect.stringContaining('leaves') });
  });
  it('各国原文里的词都能找到同一家族，命中内容是该国原文；原文是全角的，用半角也能搜到', async () => {
    await using((c) => c.edit(`${FAMILY}/CN209000000005.text.json`, (d) => { d.description = '第１销轴用于门。'; }), async () => {
      for (const [country, q, original] of [['CN', '第1销轴', '第１销轴'], ['KR', '날개판', '날개판'], ['US', 'tapered end', 'tapered end'], ['DE', 'Flügeln', 'Flügeln']] as const) {
        const { families } = await get('search', 'search', { q });
        expect(families.map((f) => f.familyId), q).toEqual(['FAM-DEMO']);
        expect(families[0]!.patents, q).toHaveLength(5);
        expect(families[0]!.patents.find((p) => p.patent.docId.startsWith(country))!.excerpt!.text, q).toContain(original);
      }
    });
  });
  it.skipIf(noSamples)('真实样板：中、日、韩、英文各取原文里的词，都找到同一家族，命中内容是该国原文', async () => {
    await using((c) => addLibrary(c, SAMPLES), async () => {
      // 日文原文写的是全角的“第１軸受”
      const { families: wide } = await get('search', 'search', { q: '第1軸受' });
      expect(wide.find((f) => f.familyId === 'PAT-SPIN-001')!.patents.find((p) => p.patent.country === 'JP')!.excerpt!.text).toContain('第１軸受');
      for (const [country, q] of [['CN', '驱动轴'], ['JP', '駆動軸'], ['KR', '구동축'], ['US', 'drive shaft']]) {
        const { families } = await get('search', 'search', { q: q! });
        const family = families.find((f) => f.familyId === 'PAT-SPIN-001')!;
        expect(family.patents, q).toHaveLength(6);
        expect(family.patents.find((p) => p.patent.country === country)!.excerpt!.text!.toLowerCase()).toContain(q);
      }
    });
  });
});

describe.runIf(search)('按关键词筛选专利', () => {
  it('只留命中的家族，写明筛选以前有几个', async () => {
    const list = async (q: string) => { const { families, total } = await get('patents', 'patents', { countries: 'US', q }); return [families.length, total]; };
    expect([await list('leaves'), await list('查不到的词')]).toEqual([[1, 1], [0, 1]]);
  });
});

it.skipIf(noSamples)('真实样板与虚构内容放在一起时都看得到，不分产品', async () => {
  await using((c) => addLibrary(c, SAMPLES), async () => {
    const { families } = await get('catalog', 'catalog');
    expect(families.map((f) => f.familyId)).toEqual(expect.arrayContaining(['FAM-DEMO', 'PAT-SPIN-001', 'FAM-US08565004']));
  });
});
