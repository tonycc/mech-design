import { randomBytes } from 'node:crypto';
import { renameSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect, type Db, findBySymptom, findPatents, findStructures, hasPgroonga, migrateAll, schema, searchLibrary } from '@mech-design/server';
import { readLibrary, replaceLibrary } from '@mech-design/wiki-compiler';
import { Copy, DEMO, DOMAIN, FAMILY, noSamples, SAMPLES } from '../library.ts';

// 每次测试新建一个临时数据库，用完删除，不碰 DATABASE_URL 指向的库里的内容
const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
const search = await hasPgroonga(admin.db);

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !search });
  await migrateAll(db, { withoutSearch: !search });
});
afterAll(async () => {
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});
beforeEach(() => replaceLibrary(db, readLibrary(DEMO)));

const TABLES = ['patent_documents', 'patent_rights', 'patent_claims', 'patent_coverage', 'design_knowledge', 'domain_vocabularies', 'wiki_pages'];
const dump = async () => {
  const out: Record<string, unknown> = {};
  for (const t of TABLES) out[t] = (await db.execute(sql`select to_jsonb(x) as row from ${sql.identifier(t)} x order by to_jsonb(x)::text`)).rows;
  return out;
};
const count = async (table: string) => Number((await db.execute<{ n: string }>(sql`select count(*) as n from ${sql.identifier(table)}`)).rows[0]!.n);
const withCopy = async (change: (copy: Copy) => void, use: (root: string) => Promise<void>) => {
  const copy = new Copy();
  try {
    change(copy);
    await use(copy.root);
  } finally {
    copy.dispose();
  }
};
const query = { domain: 'demo-hinge', slots: ['pin_joint'], on: '2026-12-23' };

describe('导入', () => {
  it('内容完整，EP 展开到每个生效国', async () => {
    expect(await count('patent_documents')).toBe(5);
    expect(await count('patent_claims')).toBe(11);
    expect(await count('patent_rights')).toBe(4 + 39);
    expect(await count('design_knowledge')).toBe(5);
    expect(await count('patent_coverage')).toBe(2);
  });
  it('重复导入结果不变', async () => {
    const before = await dump();
    await replaceLibrary(db, readLibrary(DEMO));
    expect(await dump()).toEqual(before);
  });
  it('文件里删掉的记录，库里也删掉', async () => {
    await withCopy(
      (c) => c.remove(`${DOMAIN}/records/knowledge/structures.yaml`).edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => d.knowledge.pop()).edit(`${FAMILY}/family.yaml`, (d) => d.members.pop()).remove(`${FAMILY}/CN209000000005.yaml`).remove(`${FAMILY}/CN209000000005.text.json`),
      async (root) => {
        const { deleted } = await replaceLibrary(db, readLibrary(root));
        expect(deleted).toEqual({ patents: 1, rights: 1, claims: 1, coverage: 0, knowledge: 4, vocabularies: 0, pages: 0 });
        expect([await count('patent_documents'), await count('patent_rights'), await count('design_knowledge')]).toEqual([4, 42, 1]);
      },
    );
  });
  it('有一处不合格就整体不导入', async () => {
    const before = await dump();
    await withCopy(
      (c) => c.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.knowledge[0].statement = '改过'; }).edit(`${FAMILY}/US90000001.yaml`, (d) => d.independent_claims.pop()),
      async (root) => { await expect(replaceLibrary(db, readLibrary(root))).rejects.toThrow('未导入'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('知识文件读不出来时不导入，不会当成已删除', async () => {
    const before = await dump();
    await withCopy(
      (c) => c.write(`${DOMAIN}/records/knowledge/basics.yaml`, 'knowledge: ['),
      async (root) => { await expect(replaceLibrary(db, readLibrary(root))).rejects.toThrow('无法读取'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('记录放错位置时不导入，不会当成已删除', async () => {
    const before = await dump();
    await withCopy(
      (c) => renameSync(c.path(`${DOMAIN}/records/patents`), c.path(`${DOMAIN}/records/patent`)),
      async (root) => { await expect(replaceLibrary(db, readLibrary(root))).rejects.toThrow('名称不符合约定'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('一条记录都没有时不导入，不会清空数据库', async () => {
    const before = await dump();
    await withCopy(
      (c) => c.remove(`${DOMAIN}/records/patents`).remove(`${DOMAIN}/records/knowledge`).remove(`${DOMAIN}/records/coverage.yaml`),
      async (root) => { await expect(replaceLibrary(db, readLibrary(root))).rejects.toThrow('没有找到任何记录'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('非专利来源的出处随知识入库', async () => {
    const reference = { ref_id: 'STD-DEMO', kind: 'standard', title: '虚构标准', author_or_publisher: '示例', edition: '2020' };
    await withCopy(
      (c) => c.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.references = [reference]; d.knowledge[0].sources = ['STD-DEMO#5.3', 'US90000001#1']; }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        const rows = await db.select().from(schema.designKnowledge).orderBy(schema.designKnowledge.recordId);
        expect(rows.map((r) => r.citedReferences)).toEqual([[reference], [], [], [], []]);
      },
    );
  });
  it('只换标准用语，校验值不变；改技术特征译述，校验值改变', async () => {
    const hash = async () => (await db.execute<{ h: string }>(sql`select content_hash as h from patent_claims where doc_id = 'US90000001' and claim_no = 1`)).rows[0]!.h;
    const before = await hash();
    const change = (edit: (e: any) => void) => withCopy((c) => c.edit(`${FAMILY}/US90000001.yaml`, (d) => edit(d.independent_claims[0].elements[1])), async (root) => { await replaceLibrary(db, readLibrary(root)); });
    await change((e) => { e.structure_terms = ['pin_joins_leaves']; });
    expect(await hash()).toBe(before);
    await change((e) => { e.feature = '销轴连接两片页板'; });
    expect(await hash()).not.toBe(before);
  });
  it.skipIf(noSamples)('真实样板可以导入', async () => {
    const { written, deleted } = await replaceLibrary(db, readLibrary(SAMPLES));
    expect(written.patents).toBe(await count('patent_documents'));
    expect(written.patents).toBeGreaterThanOrEqual(6);
    expect(deleted).toEqual({ patents: 5, rights: 43, claims: 11, coverage: 2, knowledge: 5, vocabularies: 1, pages: 3 });
  });
});

describe('按部位和国家查询', () => {
  it('一件命中，整个家族一并取出；EP 按生效国取', async () => {
    const { patents } = await findPatents(db, { ...query, countries: ['US', 'KR', 'DE', 'CN'] });
    expect(patents.map((p) => `${p.right.country} ${p.patent.docId}`)).toEqual([
      'US US90000001', 'CN CN209000000005', 'DE DE209000000004', 'DE EP90000003.1', 'KR KR1020900000002',
    ]);
  });
  it('按灯号排序并写明原因；已授权但未拆解的显示黄灯', async () => {
    const { patents } = await findPatents(db, { ...query, countries: ['US', 'KR', 'DE', 'CN'] });
    expect(patents.map((p) => `${p.patent.docId} ${p.light} ${p.reason}`)).toEqual([
      'US90000001 RED 已授权有效',
      'CN209000000005 YELLOW 已授权，未拆解',
      'DE209000000004 YELLOW 状态不明，未拆解',
      'EP90000003.1 YELLOW 审查中，未拆解',
      'KR1020900000002 YELLOW 疑似失效，未查册',
    ]);
  });
  it('取独立、引用其他主题和待确认的权利要求，不取从属和已删除的', async () => {
    const { patents } = await findPatents(db, { ...query, countries: ['US', 'KR'] });
    expect(patents.map((p) => p.claims.map((c) => c.claimNo))).toEqual([[1, 3, 4, 5], [1]]);
  });
  it('没有有效采集记录的国家列为未覆盖', async () => {
    const uncovered = async (on: string) => (await findPatents(db, { ...query, on, countries: ['US', 'DE', 'JP'] })).uncovered.map((u) => u.country);
    expect(await uncovered('2026-12-23')).toEqual(['DE', 'JP']);
    expect(await uncovered('2027-03-02')).toEqual(['US', 'DE', 'JP']);
  });
  it('与官方库核对不一致的，仍列为未覆盖', async () => {
    await withCopy(
      (c) => c.edit(`${DOMAIN}/records/coverage.yaml`, (d) => { Object.assign(d.coverage[0], { official_check_result: '不一致', official_check_note: '漏 3 件' }); }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        expect((await findPatents(db, { ...query, countries: ['US'] })).uncovered).toEqual([{ country: 'US', slot: 'pin_joint' }]);
      },
    );
  });
  it.each([['EP', '须写具体国家'], ['WO', '须写具体国家'], ['UK', '不是有效的两位国家代码'], ['us', '不是有效的两位国家代码']])('国家写成 %s 时报错，不返回 0 件', async (country, message) => {
    await expect(findPatents(db, { ...query, countries: ['US', country] })).rejects.toThrow(message);
  });
  it('查过册的白灯不取，黄灯照取', async () => {
    await withCopy(
      (c) => c.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true, checked_by: '示例', checked_on: '2026-12-01' }); }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        const { patents } = await findPatents(db, { ...query, countries: ['KR', 'DE'] });
        expect(patents.map((p) => p.right.country)).toEqual(['DE', 'DE']);
      },
    );
  });
  it('其他品类和未登记的部位查不到', async () => {
    expect((await findPatents(db, { ...query, domain: 'other', countries: ['US'] })).patents).toEqual([]);
    expect((await findPatents(db, { ...query, slots: ['x_slot'], countries: ['US'] })).patents).toEqual([]);
    await expect(findPatents(db, { ...query, slots: [], countries: ['US'] })).rejects.toThrow('不能为空');
  });
});

describe('绕过程序直接写库也会被拦下', () => {
  const doc = { docId: 'US90000001', country: 'US' };
  const cause = (p: Promise<unknown>) => p.then(() => '没有报错', (e) => String((e as Error & { cause?: Error }).cause?.message ?? e));
  it('没有查册人的白灯', async () => {
    expect(await cause(db.update(schema.patentRights).set({ statusLight: 'WHITE' }).where(sql`doc_id = ${doc.docId}`))).toContain('white_light_needs_register_check');
  });
  it('没有来源的结论、没有单位的数值', async () => {
    expect(await cause(db.update(schema.designKnowledge).set({ sources: [] }))).toContain('knowledge_needs_source');
    expect(await cause(db.update(schema.designKnowledge).set({ unit: null }))).toContain('knowledge_value_needs_unit');
  });
  it('同一专利重复入库、规定以外的类型', async () => {
    const [row] = await db.select().from(schema.patentDocuments).limit(1);
    expect(await cause(db.insert(schema.patentDocuments).values(row!))).toContain('patent_documents_pkey');
    expect(await cause(db.execute(sql`update patent_claims set kind = 'x'`))).toContain('patent_claim_kind_valid');
  });
});

/** 查询读到一半时完成一次导入：导入方先锁住权利要求表，等查询停在这张表上，再写入并提交 */
async function importDuring<T>(root: string, read: () => Promise<T>): Promise<T> {
  const other = connect(url.href);
  try {
    let reading: Promise<T> | undefined;
    await other.db.transaction(async (tx) => {
      await tx.execute(sql`lock table patent_claims in access exclusive mode`);
      reading = read();
      reading.catch(() => {});
      const waiting = sql`select 1 from pg_locks where relation = 'patent_claims'::regclass and not granted`;
      await expect.poll(async () => (await admin.db.execute(sql`select 1 from pg_stat_activity where datname = ${name} and wait_event_type = 'Lock'`)).rowCount, { timeout: 5000 }).toBe(1);
      expect((await tx.execute(waiting)).rowCount).toBe(1);
      await replaceLibrary(tx as unknown as Db, readLibrary(root));
    });
    return await reading!;
  } finally {
    await other.close();
  }
}
/** 新版本里没有美国这件 */
const withoutUs = (c: Copy) =>
  c
    .edit(`${FAMILY}/family.yaml`, (d) => { d.members = d.members.filter((m: string) => m !== 'US90000001'); })
    .edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.domain_slots = { 'demo-hinge': ['pin_joint'] }; })
    .edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { for (const k of d.knowledge) k.sources = ['KR1020900000002#1']; })
    .remove(`${FAMILY}/US90000001.yaml`)
    .remove(`${FAMILY}/US90000001.text.json`);

describe('结构和故障现象', () => {
  const ask = { domain: 'demo-hinge', slot: 'pin_joint', on: '2026-12-23' };
  it('按部位列出每种结构对各国专利的结果，写明缺哪个技术特征并附原文；外观设计只给件数', async () => {
    const { structures, designs, uncovered } = await findStructures(db, { ...ask, countries: ['US', 'KR', 'DE', 'CN'] });
    const line = (r: (typeof structures)[number]['results'][number]) => `${r.country} ${r.docId} ${r.light} ${r.comparison?.verdict}`;
    expect(structures.map((s) => s.structure.recordId)).toEqual(['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']);
    expect(structures[2]!.results.map(line)).toEqual([
      'US US90000001 RED missing', 'DE DE209000000004 YELLOW see_text', 'DE EP90000003.1 YELLOW see_text', 'KR KR1020900000002 YELLOW complete',
    ]);
    expect(structures[2]!.results[0]!.comparison).toEqual({
      verdict: 'missing',
      claims: [
        { claimNo: 1, terms: ['tapered_pin_end'], elements: [{ id: 'US-C1-F2', feature: '销轴连接两片页板，端部带锥度', quote: 'a pin joining the leaves, the pin having a tapered end.', choice: false }] },
        { claimNo: 3, terms: ['pin_pressed_into_leaf'], elements: [{ id: 'US-C3-F1', feature: '两片页板，销轴压入其中一片', quote: 'A hinge comprising: two leaves; and a pin pressed into one of the leaves.', choice: false }] },
      ],
      notCompared: [4, 5],
    });
    expect(structures[2]!.related.map((k) => k.recordId)).toEqual(['DK-DEMO-001', 'DK-DEMO-002']);
    expect([designs, uncovered]).toEqual([1, ['KR', 'DE', 'CN']]);
  });
  it('白灯列出但不比对；没选地区时报错；没有结构的部位仍给出未覆盖', async () => {
    await withCopy(
      (c) => c.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true, checked_by: '示例', checked_on: '2026-12-01' }); }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        const { structures } = await findStructures(db, { ...ask, countries: ['KR'] });
        expect(structures[0]!.results).toEqual([expect.objectContaining({ light: 'WHITE', reason: '已查册失效', comparison: null })]);
      },
    );
    await expect(findStructures(db, { ...ask, countries: [] })).rejects.toThrow('请先选择');
    expect(await findStructures(db, { ...ask, slot: 'x_slot', countries: ['US'] })).toEqual({ structures: [], patents: [], designs: 0, uncovered: ['US'] });
  });
  it('部位没有录入结构时，仍列出已有专利', async () => {
    await withCopy(
      (c) => c.remove(`${DOMAIN}/records/knowledge/structures.yaml`),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        const found = await findStructures(db, { ...ask, countries: ['US'] });
        expect(found).toMatchObject({ structures: [], patents: [{ docId: 'US90000001', light: 'RED' }], uncovered: [] });
      },
    );
  });
  it('只写了具体零件的结构，按上位用语对照', async () => {
    await withCopy(
      (c) => c
        .edit(`${DOMAIN}/domain_schema.yaml`, (d) => d.structure_terms.push({ id: 'spring_pin', kind: '零件', name: '弹簧销', key: false }))
        .edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { d.knowledge[0].structure_terms = { two_leaves: 'yes', spring_pin: 'yes', tapered_pin_end: 'yes' }; }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        const { structures } = await findStructures(db, { ...ask, countries: ['KR'] });
        expect(structures[0]!.results[0]!.comparison!.verdict).toBe('complete');
      },
    );
  });
  it('升级后还没重新导入时，提示先导入', async () => {
    await db.update(schema.domainVocabularies).set({ symptomTags: [] });
    await expect(findBySymptom(db, { symptom: 'leaf_sagging', countries: [], on: ask.on })).rejects.toThrow('还没有登记故障现象');
  });
  it('从故障现象查到失效模式、结构和专利；没有登记的报错', async () => {
    const found = await findBySymptom(db, { symptom: 'leaf_sagging', countries: ['US', 'KR'], on: '2026-12-23' });
    expect(found.symptom.name).toBe('页板下垂');
    expect(found.failureModes.map((k) => k.recordId)).toEqual(['DK-DEMO-002']);
    expect(found.structures.map((k) => k.recordId)).toEqual(['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']);
    expect(found.families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
    expect(found.uncovered).toEqual([{ domain: 'demo-hinge', country: 'KR', slot: 'pin_joint' }]);
    await expect(findBySymptom(db, { symptom: 'x', countries: [], on: '2026-12-23' })).rejects.toThrow('没有登记');
  });
  it.skipIf(noSamples)('真实样板：两个现象都对应到失效模式', async () => {
    await replaceLibrary(db, readLibrary(SAMPLES));
    for (const s of ['batch_hand_feel_dispersion', 'binding_after_lid_retightening']) {
      const found = await findBySymptom(db, { symptom: s, countries: [], on: '2026-12-23' });
      expect([found.failureModes, found.structures].map((x) => x.map((k) => k.recordId))).toEqual([['DK-SPIN-006'], ['ST-SPIN-004']]);
    }
  });
  it('直接写库时，结构没有标准用语会被拦下', async () => {
    await expect(db.update(schema.designKnowledge).set({ structureTerms: null }).where(sql`kind = 'structure'`)).rejects.toMatchObject({ cause: { constraint: 'structure_needs_terms' } });
  });
  it('查询中途遇到导入，仍返回完整的旧版本', async () => {
    const read = () => findStructures(db, { ...ask, countries: ['US', 'KR'] });
    const before = await read();
    await withCopy(withoutUs, async (root) => {
      expect(await importDuring(root, read)).toEqual(before);
      expect((await read()).structures[0]!.results.map((r) => r.docId)).toEqual(['KR1020900000002']);
    });
  });
});

it('按部位查询中途遇到导入，仍返回完整的旧版本', async () => {
  const read = () => findPatents(db, { ...query, countries: ['US', 'KR'] });
  const before = await read();
  await withCopy(withoutUs, async (root) => {
    expect(await importDuring(root, read)).toEqual(before);
    expect((await read()).patents.map((p) => p.patent.docId)).toEqual(['KR1020900000002']);
  });
});

// CI 设 REQUIRE_PGROONGA=1，那里缺扩展算失败；本地普通 PostgreSQL 上跳过
describe.skipIf(!search && !process.env.REQUIRE_PGROONGA)('搜索', () => {
  const find = (text: string, countries: string[] = ['US']) => searchLibrary(db, { text, countries, on: '2026-12-23' });
  const hitsOf = async (text: string, docId: string) => (await find(text)).families.flatMap((f) => f.patents).find((p) => p.patent.docId === docId)?.hits;

  it.each(['US 9,000,001 hinge', 'KR 90-0000002 핀', 'US9000001B2, KR900000002B1', '专利号US9,000,001', '9000001 900000002'])('专利号写成 %s 也能找到', async (text) => {
    expect((await find(text)).families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
  });
  it.skipIf(noSamples).each([
    'US 10,278,377 bearing', 'KR 10-2017-0026074 베어링', 'ZL201710261438.9', '特開2017-205065', '特願2016-99944', '特許第6688678号',
    'US10278377B2, CN107410235B', '专利号US10,278,377', '10278377 107410235',
  ])('真实样板：专利号写成 %s 也能找到', async (text) => {
    await replaceLibrary(db, readLibrary(SAMPLES));
    expect((await find(text)).families.map((f) => f.familyId)).toEqual(['PAT-SPIN-001']);
  });
  it.skipIf(noSamples).each([['第1轴承', 'CN201710261438.9'], ['第1 軸受', 'JP2016099944'], ['베어링', 'KR1020170026074'], ['positioning structure', 'US15450987'], ['US 10,278,377', 'US15450987']])(
    '真实样板：搜 %s，找到同一家族的全部六件',
    async (text, docId) => {
      await replaceLibrary(db, readLibrary(SAMPLES));
      const { families } = await find(text);
      const family = families.find((f) => f.familyId === 'PAT-SPIN-001')!;
      expect(family.patents).toHaveLength(6);
      expect(family.patents.find((p) => p.patent.docId === docId)!.hits.some((h) => h.direct)).toBe(true);
    },
  );
  it('上位词按叫法扩展到具体零件', async () => {
    expect(await hitsOf('销轴连接', 'US90000001')).not.toContainEqual(expect.objectContaining({ claimNo: 2 }));
    await withCopy(
      (c) => c.edit(`${DOMAIN}/domain_schema.yaml`, (d) => { d.structure_terms.find((t: any) => t.id === 'pin_joins_leaves').includes.push('bushing'); }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        expect(await hitsOf('销轴连接', 'US90000001')).toContainEqual({ word: '销轴连接', in: 'claim', claimNo: 2, direct: false });
        expect((await find('销轴连接')).terms.map((t) => t.id)).toEqual(['pin_joins_leaves']);
      },
    );
  });
  it('所含零件本身也是标准用语时逐层展开，互相包含也不会死循环', async () => {
    const add = (d: any) => d.structure_terms.push(
      { id: 'demo_part', kind: '零件', name: '衬套', synonyms: ['bushing'], includes: ['耐磨零件'], key: false },
      { id: 'demo_group', kind: '零件', name: '耐磨零件', synonyms: [], includes: ['衬套', '带锥度的销轴端部'], key: false },
    );
    await withCopy((c) => c.edit(`${DOMAIN}/domain_schema.yaml`, add), async (root) => {
      await replaceLibrary(db, readLibrary(root));
      expect(await hitsOf('耐磨', 'US90000001')).toEqual([1, 2].map((claimNo) => ({ word: '耐磨', in: 'claim', claimNo, direct: false })));
    });
  });
  it('命中位置按原词写，不写成只有同义词的标题', async () => {
    const add = (d: any) => d.structure_terms.push({ id: 'demo_groove', kind: '零件', name: 'groove', synonyms: ['合页（虚构示例）'], includes: [], key: false });
    await withCopy((c) => c.edit(`${DOMAIN}/domain_schema.yaml`, add), async (root) => {
      await replaceLibrary(db, readLibrary(root));
      expect(await hitsOf('groove', 'US90000001')).toEqual([{ word: 'groove', in: 'description', direct: true }]);
      expect(await hitsOf('groove', 'CN209000000005')).toEqual([{ word: 'groove', in: 'title', direct: false }]);
    });
  });
  it('原文没有这个叫法，按技术特征标注的标准用语找到', async () => {
    expect(await hitsOf('锥形销端', 'US90000001')).toEqual([{ word: '锥形销端', in: 'claim', claimNo: 1, direct: false }]);
  });
  it('多个词可以分别命中同族的不同文本，缺一个就不算', async () => {
    expect((await find('핀 scharnier')).families).toHaveLength(1);
    expect((await find('핀 不存在的词')).families).toEqual([]);
  });
  it('按灯号排序，写明原因；白灯排在最后；同族未命中的也列出', async () => {
    await withCopy(
      (c) => c.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true, checked_by: '示例', checked_on: '2026-12-01' }); }),
      async (root) => {
        await replaceLibrary(db, readLibrary(root));
        const [family] = (await find('bushing')).families;
        expect(family!.patents.map((p) => `${p.patent.docId} ${p.rights[0]!.light} ${p.rights[0]!.reason} ${p.hits.length}`)).toEqual([
          'US90000001 RED 已授权有效 1',
          'CN209000000005 YELLOW 已授权，未拆解 0',
          'DE209000000004 YELLOW 状态不明，未拆解 0',
          'EP90000003.1 YELLOW 状态不明，未拆解 0',
          'KR1020900000002 WHITE 已查册失效 0',
        ]);
        // 同一件 EP 在各国状态不同，原因按国家写
        const ep = family!.patents.find((p) => p.patent.docId === 'EP90000003.1')!;
        expect(['AL', 'DE'].map((c) => ep.rights.find((r) => r.right.country === c)!.reason)).toEqual(['状态不明，未拆解', '审查中，未拆解']);
      },
    );
  });
  it('已删除的权利要求不算命中', async () => {
    expect((await find('삭제')).families).toEqual([]);
  });
  it('也查设计知识', async () => {
    expect((await find('润滑方式')).knowledge.map((k) => k.recordId)).toEqual(['DK-DEMO-002']);
  });
  it('结构和故障现象单列；含有所查用语的结构也能找到', async () => {
    const bySpring = await find('弹簧销');
    expect(bySpring.structures.map((k) => k.recordId)).toEqual(['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']);
    expect(bySpring.knowledge).toEqual([]);
    expect((await find('锥形销端')).structures.map((k) => k.recordId)).toEqual(['ST-DEMO-001']);
    const sagging = await find('页板下垂');
    expect(sagging.symptoms).toEqual([{ id: 'leaf_sagging', name: '页板下垂' }]);
    expect(sagging.knowledge.map((k) => k.recordId)).toEqual(['DK-DEMO-002']);
    expect(sagging.families[0]!.patents[0]!.hits).toEqual([{ word: '页板下垂', in: 'symptom', direct: true }]);
  });
  it('须判断的结构也能搜到；表格里的简称能搜到专利', async () => {
    const unclear = (c: Copy) => c.edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { d.knowledge[2].structure_terms.tapered_pin_end = 'unclear'; });
    await withCopy(unclear, async (root) => {
      await replaceLibrary(db, readLibrary(root));
      expect((await find('锥形销端')).structures.map((k) => k.recordId)).toEqual(['ST-DEMO-001', 'ST-DEMO-003']);
      expect((await find('锥度端部')).families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
    });
  });
  it.skipIf(noSamples)('真实样板：须判断的结构也能搜到；表格里的简称能搜到专利', async () => {
    await replaceLibrary(db, readLibrary(SAMPLES));
    expect((await find('卡簧')).structures.map((k) => k.recordId)).toEqual(['ST-SPIN-001', 'ST-SPIN-002', 'ST-SPIN-003', 'ST-SPIN-005', 'ST-SPIN-006']);
    for (const word of ['轴端定位件', '从轴端卡合', '位于轴承外侧', '手柄在凸起部侧', '轴承设于凸起部']) {
      expect((await find(word)).families.map((f) => f.familyId), word).toContain('PAT-SPIN-001');
    }
  });
  it('查不到时列出未覆盖的国家和部位；没选地区时不当作没有缺口', async () => {
    expect(await find('不存在的词', ['US', 'JP'])).toEqual({ terms: [], highlight: ['不存在的词'], families: [], knowledge: [], structures: [], symptoms: [], uncovered: [{ domain: 'demo-hinge', country: 'JP', slot: 'pin_joint' }] });
    expect((await find('不存在的词', ['JP', 'JP'])).uncovered).toHaveLength(1);
    expect((await find('不存在的词', [])).uncovered).toBeNull();
    await expect(find('pin', ['EP'])).rejects.toThrow('须写具体国家');
  });
  it('符号不当作查询语法，只有符号时报错', async () => {
    expect((await find('pin OR 不存在的词')).families).toHaveLength(0);
    expect((await find('pin - ("')).families).toHaveLength(1);
    await expect(find(' - ("')).rejects.toThrow('请输入');
  });
  it('旧库迁移后还没重新导入时报错，不返回 0 件', async () => {
    await db.delete(schema.domainVocabularies);
    await expect(find('pin')).rejects.toThrow('还没有导入');
  });
  it('搜索中途遇到导入，仍返回完整的旧版本', async () => {
    const before = await find('pin');
    await withCopy(withoutUs, async (root) => {
      expect(await importDuring(root, () => find('pin'))).toEqual(before);
      expect((await find('pin')).families[0]!.patents).toHaveLength(4);
    });
  });
  it.each([['虚构品类', DEMO, '핀'], ...(noSamples ? [] : [['真实样板', SAMPLES, '第1軸受']])] as [string, string, string][])('%s：走索引和直接扫描，结果相同', async (_, source, found) => {
    await replaceLibrary(db, readLibrary(source));
    // 标题末尾接权利人开头：不同字段不能连成一个词
    const across = ['机构shimano', '机构 shimano'];
    const words = [...across, 'pin', 'bear', 'positioning structure', '第1軸受', '軸', '轴承', '베어링', '링', '(26)', 'm3', '1轴', 'shaft-', 'fig. 1', found];
    const run = (index: boolean) =>
      db.transaction(async (tx) => {
        await tx.execute(sql.raw(index ? 'set local enable_seqscan = off' : 'set local enable_indexscan = off; set local enable_bitmapscan = off'));
        const out: Record<string, unknown> = {};
        for (const [table, id] of [['patent_claims', `doc_id || '#' || claim_no`], ['patent_documents', 'doc_id'], ['design_knowledge', 'record_id']] as const) {
          const match = (w: string) => sql`from ${sql.identifier(table)} where search_text &@| ${sql.param([w])}::text[]`;
          const plan = JSON.stringify((await tx.execute(sql`explain select 1 ${match('pin')}`)).rows);
          expect(plan.includes(`${table}_search`)).toBe(index);
          for (const w of words) out[`${table} ${w}`] = (await tx.execute(sql`select ${sql.raw(id)} as id ${match(w)} order by 1`)).rows.map((r) => r.id);
        }
        return out;
      });
    const indexed = await run(true);
    expect(indexed).toEqual(await run(false));
    expect(indexed[`patent_claims ${found}`]).not.toEqual([]);
    for (const w of across) expect(indexed[`patent_documents ${w}`]).toEqual([]);
  });
});
