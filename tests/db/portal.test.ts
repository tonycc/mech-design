import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, buildApp, connect, type Db, hasPgroonga, migrateAll } from '@mech-design/server';
import { readLibrary, replaceLibrary } from '@mech-design/wiki-compiler';
import { Copy, DEMO, DOMAIN, FAMILY, noSamples, SAMPLES } from '../library.ts';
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
const slot = { domain: 'demo-hinge', slot: 'pin_joint' };
const white = (c: Copy) => c.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true, checked_by: '示例', checked_on: '2026-12-01' }); });

describe('门户接口', () => {
  it('目录给出品类、部位、用语和现象的中文名，设计知识按类型计数，不含结构方案', async () => {
    const { domains, knowledge } = await get('catalog', 'catalog');
    expect(domains.map((d) => [d.name, d.slots])).toEqual([['合页（虚构示例）', [{ id: 'pin_joint', name: '销轴连接' }]], ['通用', []]]);
    expect(domains[0]!.symptoms).toEqual([{ id: 'leaf_sagging', name: '页板下垂' }]);
    expect(domains[0]!.families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
    expect(knowledge.map((k) => k.kind)).not.toContain('structure');
    const list = await get('knowledge', 'knowledge');
    expect(list.map((k) => k.kind)).not.toContain('structure');
    expect(list.length).toBe(knowledge.reduce((n, k) => n + k.n, 0));
  });
  it('设计知识的来源写成公开号，能连到专利和权利要求', async () => {
    const list = await get('knowledge', 'knowledge');
    expect(list.find((k) => k.recordId === 'DK-DEMO-002')!.links).toEqual([{ docId: 'US90000001', claimNo: 2, label: 'US9000001B2 权利要求 2' }]);
  });
  it('部位：没选地区时不给出风险，仍列出失效模式和相关专利', async () => {
    const before = await get('slot', 'slot', slot);
    expect([before.risks, before.failureModes.length, before.families.length]).toEqual([null, 1, 1]);
    const after = await get('slot', 'slot', { ...slot, countries: 'US,JP' });
    expect(after.risks!.uncovered).toEqual(['JP']);
    expect(after.risks!.structures.length).toBeGreaterThan(0);
    expect((await ask('slot', { domain: 'demo-hinge', slot: 'x' })).status).toBe(404);
  });
  it('结构：没选地区时 results 和 uncovered 都是 null', async () => {
    const before = await get('structure', 'structures/ST-DEMO-001', {});
    expect([before.structure.statement.length > 0, before.results, before.uncovered]).toEqual([true, null, null]);
    const after = await get('structure', 'structures/ST-DEMO-001', { countries: 'US,JP' });
    expect(after.results!.map((r) => r.country)).toContain('US');
    expect(after.uncovered).toEqual([{ domain: 'demo-hinge', country: 'JP', slot: 'pin_joint' }]);
    expect((await ask('structures/DK-DEMO-002')).status).toBe(404);
  });
  it('结构涉及多个部位时，各部位的专利和未覆盖都列出', async () => {
    const two = (c: Copy) => c
      .edit(`${DOMAIN}/domain_schema.yaml`, (d) => d.component_slots.unshift({ id: 'end_stop', name: '端部限位' }))
      .edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { d.knowledge[0].applies_to.component_slots = ['end_stop', 'pin_joint']; });
    await using(two, async () => {
      const { results, uncovered } = await get('structure', 'structures/ST-DEMO-001', { countries: 'US' });
      expect(results!.map((r) => r.docId)).toEqual(['US90000001']);
      expect(uncovered).toEqual([{ domain: 'demo-hinge', country: 'US', slot: 'end_stop' }]);
    });
  });
  it('适用于该部位的通用失效模式也列出', async () => {
    const common = (c: Copy) => {
      mkdirSync(c.path('common/records/knowledge'), { recursive: true });
      renameSync(c.path(`${DOMAIN}/records/knowledge/basics.yaml`), c.path('common/records/knowledge/basics.yaml'));
    };
    await using(common, async () => {
      expect((await get('slot', 'slot', slot)).failureModes.map((k) => [k.recordId, k.domainId])).toEqual([['DK-DEMO-002', 'common']]);
    });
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
  it('按部位和国家列专利：外观设计只给件数；0 件时仍给出未覆盖的国家', async () => {
    const { families } = await get('patents', 'patents', { ...slot, countries: 'US,CN' });
    expect(families.map((f) => [f.patents.map((p) => p.country), f.designs])).toEqual([[['US'], 1]]);
    expect(await get('patents', 'patents', { ...slot, countries: 'JP' })).toEqual({ families: [], uncovered: ['JP'], unchecked: 0, unplaced: 0 });
  });
  it('已确认失效的只在单独一页列出', async () => {
    expect(await get('expired', 'patents/expired')).toEqual([]);
    await using(white, async () => {
      expect((await get('expired', 'patents/expired')).flatMap((f) => f.patents.map((p) => [p.country, p.light]))).toEqual([['KR', 'WHITE']]);
      expect((await get('patents', 'patents', { ...slot, countries: 'KR' })).families).toEqual([]);
    });
  });
  it('已授权但未拆解的专利显示黄灯，注明“已授权，未拆解”', async () => {
    // 样板里已授权未拆解的 CN 是外观设计，门户不列，改用未拆解的 DE 实用新型
    const granted = (c: Copy) => c.edit(`${FAMILY}/DE209000000004.yaml`, (d) => { Object.assign(d.rights[0], { public_source_status: 'GRANTED_ACTIVE', status_light: 'RED' }); });
    await using(granted, async () => {
      const { families } = await get('patents', 'patents', { ...slot, countries: 'DE' });
      const de = families.flatMap((f) => f.patents).find((p) => p.docId === 'DE209000000004');
      expect([de?.light, de?.reason]).toEqual(['YELLOW', '已授权，未拆解']);
      const [status] = await get('status', 'status', { countries: 'DE' });
      expect(status!.patents.find((p) => p.docId === 'DE209000000004')!.lights.DE).toMatchObject({ light: 'YELLOW', reason: '已授权，未拆解' });
    });
  });
  it('各国法律状态：EP 按生效国显示', async () => {
    const [group] = await get('status', 'status', { countries: 'US,DE' });
    const lights = Object.fromEntries(group!.patents.map((p) => [p.docId, Object.keys(p.lights)]));
    expect(lights.US90000001).toEqual(['US']);
    expect(Object.values(lights).flat()).toContain('DE');
  });
  it('从现象查到失效模式、涉及的结构和专利；查不到时给出未覆盖', async () => {
    const hit = await get('failures', 'failures', { q: '下垂', countries: 'JP' });
    expect(hit.failureModes.map((k) => k.recordId)).toEqual(['DK-DEMO-002']);
    expect(hit.failureModes[0]!.structures.length).toBeGreaterThan(0);
    expect(hit.families.length).toBe(1);
    const miss = await get('failures', 'failures', { q: '不存在的现象', countries: 'US,JP' });
    expect(miss).toEqual({ failureModes: [], families: [], uncovered: [{ domain: 'demo-hinge', country: 'JP', slot: 'pin_joint' }] });
    expect((await get('failures', 'failures', { q: '不存在的现象' })).uncovered).toBeNull();
  });
  it('输入有误时说明原因；程序出错不把细节交给页面', async () => {
    expect(await ask('patents', { ...slot, countries: 'EP' })).toEqual({ status: 400, body: { message: 'EP 是地区局代码，不是国家，须写具体国家' } });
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
    await using((c) => cpSync(join(SAMPLES, 'domains'), join(c.files, 'domains'), { recursive: true }), async () => {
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

it('两个品类放在一起时都看得到', async () => {
  const change = (c: Copy) => {
    mkdirSync(join(c.files, 'domains/demo-latch'));
    cpSync(join(c.files, DOMAIN, 'domain_schema.yaml'), join(c.files, 'domains/demo-latch/domain_schema.yaml'));
    c.edit('domains/demo-latch/domain_schema.yaml', (d) => {
      d.name = '门闩（虚构示例）';
      d.structure_terms = [{ id: 'latch_bolt', kind: '零件', name: '闩舌', synonyms: [], key: true }];
      d.symptom_tags = [{ id: 'latch_stuck', name: '闩舌卡滞' }];
    });
  };
  await using(change, async () => {
    const { domains } = await get('catalog', 'catalog');
    expect(domains.map((d) => d.id)).toEqual(expect.arrayContaining(['demo-hinge', 'demo-latch']));
    expect(domains.find((d) => d.id === 'demo-latch')).toMatchObject({ name: '门闩（虚构示例）', slots: [{ name: '销轴连接' }] });
    expect(domains.find((d) => d.id === 'demo-hinge')!.families).toHaveLength(1);
  });
});

it.skipIf(noSamples)('真实样板与虚构品类放在一起时，两个品类都看得到', async () => {
  await using((c) => cpSync(join(SAMPLES, 'domains'), join(c.files, 'domains'), { recursive: true }), async () => {
    const { domains } = await get('catalog', 'catalog');
    expect(domains.filter((d) => d.families.length).map((d) => d.id)).toEqual(expect.arrayContaining(['demo-hinge', 'fishing-reel-gear']));
    expect(domains.every((d) => d.name && d.slots.every((s) => s.name))).toBe(true);
  });
});
