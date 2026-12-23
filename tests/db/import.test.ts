import { randomBytes } from 'node:crypto';
import { renameSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect, type Db, findPatents, hasPgroonga, migrateAll, schema } from '@mech-design/server';
import { importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { Copy, DEMO, DOMAIN, FAMILY, REPO } from '../library.ts';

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
beforeEach(() => importLibrary(db, readLibrary(DEMO)));

const TABLES = ['patent_documents', 'patent_rights', 'patent_claims', 'patent_coverage', 'design_knowledge', 'wiki_pages'];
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
    expect(await count('design_knowledge')).toBe(2);
    expect(await count('patent_coverage')).toBe(2);
  });
  it('重复导入结果不变', async () => {
    const before = await dump();
    await importLibrary(db, readLibrary(DEMO));
    expect(await dump()).toEqual(before);
  });
  it('文件里删掉的记录，库里也删掉', async () => {
    await withCopy(
      (c) => c.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => d.knowledge.pop()).edit(`${FAMILY}/family.yaml`, (d) => d.members.pop()).remove(`${FAMILY}/CN209000000005.yaml`).remove(`${FAMILY}/CN209000000005.text.json`),
      async (root) => {
        const { deleted } = await importLibrary(db, readLibrary(root));
        expect(deleted).toEqual({ patents: 1, rights: 1, claims: 1, coverage: 0, knowledge: 1 });
        expect([await count('patent_documents'), await count('patent_rights'), await count('design_knowledge')]).toEqual([4, 42, 1]);
      },
    );
  });
  it('有一处不合格就整体不导入', async () => {
    const before = await dump();
    await withCopy(
      (c) => c.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.knowledge[0].statement = '改过'; }).edit(`${FAMILY}/US90000001.yaml`, (d) => d.independent_claims.pop()),
      async (root) => { await expect(importLibrary(db, readLibrary(root))).rejects.toThrow('未导入'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('知识文件读不出来时不导入，不会当成已删除', async () => {
    const before = await dump();
    await withCopy(
      (c) => c.write(`${DOMAIN}/records/knowledge/basics.yaml`, 'knowledge: ['),
      async (root) => { await expect(importLibrary(db, readLibrary(root))).rejects.toThrow('无法读取'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('记录放错位置时不导入，不会当成已删除', async () => {
    const before = await dump();
    await withCopy(
      (c) => renameSync(c.path(`${DOMAIN}/records/patents`), c.path(`${DOMAIN}/records/patent`)),
      async (root) => { await expect(importLibrary(db, readLibrary(root))).rejects.toThrow('名称不符合约定'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('一条记录都没有时不导入，不会清空数据库', async () => {
    const before = await dump();
    await withCopy(
      (c) => c.remove(`${DOMAIN}/records/patents`).remove(`${DOMAIN}/records/knowledge`),
      async (root) => { await expect(importLibrary(db, readLibrary(root))).rejects.toThrow('没有找到任何记录'); },
    );
    expect(await dump()).toEqual(before);
  });
  it('非专利来源的出处随知识入库', async () => {
    const reference = { ref_id: 'STD-DEMO', kind: 'standard', title: '虚构标准', author_or_publisher: '示例', edition: '2020' };
    await withCopy(
      (c) => c.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.references = [reference]; d.knowledge[0].sources = ['STD-DEMO#5.3', 'US90000001#1']; }),
      async (root) => {
        await importLibrary(db, readLibrary(root));
        const rows = await db.select().from(schema.designKnowledge).orderBy(schema.designKnowledge.recordId);
        expect(rows.map((r) => r.citedReferences)).toEqual([[reference], []]);
      },
    );
  });
  it('只换标准用语，校验值不变；改要件译述，校验值改变', async () => {
    const hash = async () => (await db.execute<{ h: string }>(sql`select content_hash as h from patent_claims where doc_id = 'US90000001' and claim_no = 1`)).rows[0]!.h;
    const before = await hash();
    const change = (edit: (e: any) => void) => withCopy((c) => c.edit(`${FAMILY}/US90000001.yaml`, (d) => edit(d.independent_claims[0].elements[1])), async (root) => { await importLibrary(db, readLibrary(root)); });
    await change((e) => { e.structure_terms = ['pin_joins_leaves']; });
    expect(await hash()).toBe(before);
    await change((e) => { e.feature = '销轴连接两片页板'; });
    expect(await hash()).not.toBe(before);
  });
  it('仓库里的真实样板可以导入', async () => {
    const { written, deleted } = await importLibrary(db, readLibrary(REPO));
    expect(written.patents).toBe(await count('patent_documents'));
    expect(written.patents).toBeGreaterThanOrEqual(6);
    expect(deleted).toEqual({ patents: 5, rights: 43, claims: 11, coverage: 2, knowledge: 2 });
  });
});

describe('按部位和国家查询', () => {
  it('一件命中，整个家族一并取出；EP 按生效国取', async () => {
    const { patents } = await findPatents(db, { ...query, countries: ['US', 'KR', 'DE', 'CN'] });
    expect(patents.map((p) => `${p.right.country} ${p.patent.docId}`)).toEqual([
      'CN CN209000000005', 'DE DE209000000004', 'DE EP90000003.1', 'KR KR1020900000002', 'US US90000001',
    ]);
  });
  it('取独立、引用其他主题和待确认的权利要求，不取从属和已删除的', async () => {
    const { patents } = await findPatents(db, { ...query, countries: ['US', 'KR'] });
    expect(patents.map((p) => p.claims.map((c) => c.claimNo))).toEqual([[1], [1, 3, 4, 5]]);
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
        await importLibrary(db, readLibrary(root));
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
        await importLibrary(db, readLibrary(root));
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

// CI 设 REQUIRE_PGROONGA=1，那里缺扩展算失败；本地普通 PostgreSQL 上跳过
describe.skipIf(!search && !process.env.REQUIRE_PGROONGA)('多语种全文检索', () => {
  const find = async (words: string) =>
    (await db.execute<{ id: string }>(sql`select distinct doc_id as id from patent_claims where text &@~ ${words} order by 1`)).rows.map((r) => r.id);
  it('中、日、韩、英都能查到真实样板', async () => {
    await importLibrary(db, readLibrary(REPO));
    expect(await find('第1轴承')).toEqual(['CN201710261438.9']);
    expect(await find('軸受')).toEqual(['JP2016099944']);
    expect(await find('베어링')).toEqual(['KR1020170026074']);
    expect(await find('positioning structure')).toEqual(['EP17163454.6', 'US15450987']);
  });
  it('查询用上了全文索引', async () => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const plan = JSON.stringify((await tx.execute(sql`explain select 1 from patent_claims where text &@~ 'pin'`)).rows);
      expect(plan).toContain('patent_claims_search');
    });
  });
});
