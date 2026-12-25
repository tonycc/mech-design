import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type Api, buildApp, connect, type Db, hasPgroonga, migrateAll, withFetchLock } from '@mech-design/server';
import { importLibrary, readLibrary, resolveTerm } from '@mech-design/wiki-compiler';
import { write } from '../../packages/wiki-compiler/src/family-records.ts';
import { Copy, DOMAIN, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
const search = await hasPgroonga(admin.db);
const US = `${FAMILY}/US90000001.yaml`;
const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const COMMON_TERMS = 'common/structure_terms.yaml';
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let app: ReturnType<typeof signedIn>;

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

const text = (file: string) => readFileSync(copy.path(file), 'utf8');
const swap = (file: string, from: string, to: string) => {
  const before = text(file);
  expect(before.split(from).length).toBe(2);
  copy.write(file, before.replace(from, to));
};
const CANDIDATE = '  - {id: conical_pin_tip, kind: "零件", name: "圆锥销尖", key: true, candidate: true}\n';
const US_TERMS = '[pin_joins_leaves, tapered_pin_end]';

beforeEach(async () => {
  copy = new Copy();
  // 录入：新叫法登记为候选，要件引用它。直接改文字，好核对其余排版不变
  swap(SCHEMA, 'symptom_tags:\n', `${CANDIDATE}symptom_tags:\n`);
  swap(US, US_TERMS, '[pin_joins_leaves, conical_pin_tip]   # 对齐的注释');
  await importLibrary(db, readLibrary(copy.root));
  const { root } = copy;
  app = signedIn(buildApp({ db, collection: true, resolveTerm: (id, decision) => resolveTerm({ db, root }, id, decision) }), db);
});
afterEach(async () => {
  await app.close();
  copy.dispose();
});

const get = async <K extends keyof Api>(_kind: K, path: string, query: Record<string, string> = {}): Promise<Api[K]> => {
  const r = await app.inject({ url: `/api/${path}`, query });
  expect([r.statusCode, r.json().message]).toEqual([200, undefined]);
  return r.json();
};
const decide = async (id: string, into: string | null, sameScope = true) => {
  const r = await app.inject({ method: 'PUT', url: `/api/terms/${id}`, payload: { into, sameScope } });
  return { status: r.statusCode, message: r.json().message as string | undefined };
};
const shown = async () => (await get('patent', 'patents/US90000001')).claims.flatMap((c) => c.elements ?? []).flatMap((e) => e.terms);
const files = () => [SCHEMA, COMMON_TERMS, US].map(text);
/** 不成功时，文件和门户都不变 */
const refused = async (id: string, into: string | null, message: string, sameScope = true) => {
  const before = [files(), await get('terms', 'terms')];
  const result = await decide(id, into, sameScope);
  expect(result.status).toBe(400);
  expect(result.message).toContain(message);
  expect([files(), await get('terms', 'terms')]).toEqual(before);
};

it('候选用语直接发布：专利照常可查，列表里有它和来源，名称标明候选', async () => {
  const { candidates, domains } = await get('terms', 'terms');
  expect(candidates).toEqual([{
    id: 'conical_pin_tip', name: '圆锥销尖', domain: '合页（虚构示例）',
    sources: [{ docId: 'US90000001', claimNo: 1, publication: 'US9000001B2', doubts: [] }],
    documents: [],
    targets: ['two_leaves', 'pin_joins_leaves', 'pin_pressed_into_leaf', 'tapered_pin_end'].map((id) => ({ id, name: expect.any(String) })),
  }]);
  expect(domains.flatMap((d) => d.terms).map((t) => t.id)).not.toContain('conical_pin_tip');
  expect(await shown()).toContain('圆锥销尖（候选）');
  const slot = await get('slot', 'slot', { domain: 'demo-hinge', slot: 'pin_joint', countries: 'US' });
  // 原来写明没有“带锥度的销轴端部”的结构，在候选处理完之前不能说缺少要件
  const pressed = slot.risks!.structures.find((s) => s.structure.recordId === 'ST-DEMO-003')!.results.find((r) => r.docId === 'US90000001')!;
  expect(pressed.comparison!.claims.flatMap((c) => c.terms)).toEqual(['conical_pin_tip']);
  expect(pressed.comparison!.verdict).toBe('depends');
});

const PIN_CAP = '  - {id: pin_cap, kind: "零件", name: "销帽", key: true, candidate: true}\n';
const DOUBT = (term: string, problem: string) => `          - term: ${term}\n            problem: ${problem}\n`;
/** 同一要件用了两条候选用语 */
async function doubted(...doubts: string[]) {
  swap(SCHEMA, CANDIDATE, CANDIDATE + PIN_CAP);
  swap(US, '[pin_joins_leaves, conical_pin_tip]   # 对齐的注释\n', `[pin_joins_leaves, conical_pin_tip, pin_cap]   # 对齐的注释\n        term_doubts:\n${doubts.join('')}`);
  await importLibrary(db, readLibrary(copy.root));
}
const doubtsOf = async (id: string) => (await get('terms', 'terms')).candidates.find((c) => c.id === id)?.sources.flatMap((s) => s.doubts);

it.each([['转为正式用语', null], ['并入', 'tapered_pin_end']] as const)('疑问只在所指的用语下显示，%s后删去，别的用语的疑问保留', async (_, into) => {
  await doubted(DOUBT('conical_pin_tip', '引文没有限定圆锥'), DOUBT('pin_cap', '名称不够准确'));
  expect([await doubtsOf('conical_pin_tip'), await doubtsOf('pin_cap')]).toEqual([['引文没有限定圆锥'], ['名称不够准确']]);
  const before = text(US);
  expect((await decide('conical_pin_tip', into)).status).toBe(200);
  expect(await doubtsOf('pin_cap')).toEqual(['名称不够准确']);
  expect(text(US)).toBe(before.replace(DOUBT('conical_pin_tip', '引文没有限定圆锥'), '').replace('conical_pin_tip', into ?? 'conical_pin_tip'));
});

it('只有这一条疑问的，处理后整项删去', async () => {
  await doubted(DOUBT('conical_pin_tip', '引文没有限定圆锥'));
  expect(await doubtsOf('pin_cap')).toEqual([]);
  const before = text(US);
  expect((await decide('conical_pin_tip', null)).status).toBe(200);
  expect(text(US)).toBe(before.replace(`        term_doubts:\n${DOUBT('conical_pin_tip', '引文没有限定圆锥')}`, ''));
});

it('疑问写在一行里的也能删去', async () => {
  swap(SCHEMA, CANDIDATE, CANDIDATE + PIN_CAP);
  swap(US, '[pin_joins_leaves, conical_pin_tip]   # 对齐的注释\n', '[pin_joins_leaves, conical_pin_tip, pin_cap]\n        term_doubts: [{term: conical_pin_tip, problem: 甲}, {term: pin_cap, problem: 乙}]\n');
  await importLibrary(db, readLibrary(copy.root));
  expect((await decide('conical_pin_tip', null)).status).toBe(200);
  expect([text(US).includes('甲'), await doubtsOf('pin_cap')]).toEqual([false, ['乙']]);
  expect((await decide('pin_cap', null)).status).toBe(200);
  expect(text(US)).not.toContain('term_doubts');
});

it('并入后门户显示正式用语，要件改用它，其余文字和注释不变', async () => {
  const before = text(US);
  expect(await decide('conical_pin_tip', 'tapered_pin_end')).toEqual({ status: 200, message: undefined });
  expect((await get('terms', 'terms')).candidates).toEqual([]);
  expect(await shown()).toContain('带锥度的销轴端部');
  expect((await shown()).join()).not.toContain('圆锥销尖');
  expect(text(US)).toBe(before.replace('conical_pin_tip', 'tapered_pin_end'));
  expect(text(SCHEMA)).not.toContain('conical_pin_tip');
  expect(readLibrary(copy.root).vocabularies.get('common')!.terms[0]!.synonyms).toEqual(['锥形销端', '圆锥销尖']);
});

it.runIf(search)('并入后，用候选的叫法能查到写着正式用语的专利', async () => {
  await decide('conical_pin_tip', 'tapered_pin_end');
  const found = await get('search', 'search', { q: '圆锥销尖' });
  expect(found.families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
  expect(found.terms.map((t) => t.name)).toEqual(['带锥度的销轴端部']);
});

it('要件里已有正式用语时不重复；没有同义叫法一栏的也能并入', async () => {
  expect((await decide('conical_pin_tip', 'pin_joins_leaves')).status).toBe(200);
  const library = readLibrary(copy.root);
  const us = library.families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!;
  expect(us.record.independent_claims[0]!.elements[1]!.structure_terms).toEqual(['pin_joins_leaves']);
  expect(library.vocabularies.get('demo-hinge')!.terms.find((t) => t.id === 'pin_joins_leaves')!.synonyms).toEqual(['圆锥销尖']);
});

it('并入时带上候选的同义叫法，不带简称', async () => {
  swap(SCHEMA, 'name: "圆锥销尖", ', 'name: "圆锥销尖", short_name: "销尖", synonyms: ["圆锥形销尖"], ');
  expect((await decide('conical_pin_tip', 'tapered_pin_end')).status).toBe(200);
  expect(readLibrary(copy.root).vocabularies.get('common')!.terms[0]!.synonyms).toEqual(['锥形销端', '圆锥销尖', '圆锥形销尖']);
});

it.each([['缩进', '          '], ['与键同列', '        ']])('用语分行书写、%s时，只改那一行；已有正式用语的删掉那一行', async (_, indent) => {
  const list = (...ids: string[]) => `\n${ids.map((id) => `${indent}- ${id}`).join('\n')}`;
  swap(US, ' [pin_joins_leaves, conical_pin_tip]   # 对齐的注释', list('pin_joins_leaves', 'conical_pin_tip   # 注释'));
  const before = text(US);
  const schema = text(SCHEMA);
  expect(await decide('conical_pin_tip', 'tapered_pin_end')).toEqual({ status: 200, message: undefined });
  expect(text(US)).toBe(before.replace('conical_pin_tip', 'tapered_pin_end'));
  copy.write(US, before).write(SCHEMA, schema);
  swap(COMMON_TERMS, ', "圆锥销尖"', '');
  await importLibrary(db, readLibrary(copy.root));
  expect((await decide('conical_pin_tip', 'pin_joins_leaves')).status).toBe(200);
  expect(text(US)).toBe(before.replace(`${indent}- conical_pin_tip   # 注释\n`, ''));
});

it('隔着几层包含也算对方所含的零件，不能并入；跨到别的品类才连上的也算', async () => {
  const middle = '  - {id: pin_tip, kind: "零件", name: "销尖部", includes: ["圆锥销尖"], key: true}\n';
  swap(SCHEMA, CANDIDATE, `${CANDIDATE}${middle}  - {id: pin_whole, kind: "零件", name: "整销", includes: ["销尖部"], key: true}\n`);
  await importLibrary(db, readLibrary(copy.root));
  await refused('conical_pin_tip', 'pin_whole', '“圆锥销尖”是“整销”所含的零件');
  swap(COMMON_TERMS, 'synonyms: ["锥形销端"]', 'synonyms: ["锥形销端"], includes: ["销尖部"]');
  await importLibrary(db, readLibrary(copy.root));
  await refused('conical_pin_tip', 'tapered_pin_end', '所含的零件');
});

it('记录改好却没能发布，且锁的连接断开时，如实说明；再保存一次就补上', async () => {
  await db.execute(sql.raw(`create function fail_import() returns trigger language plpgsql as $$ begin
    perform pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid();
    perform pg_sleep(0.3); raise exception '模拟导入失败'; end $$;
    create trigger fail_import before insert on domain_vocabularies execute function fail_import()`));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await decide('conical_pin_tip', 'tapered_pin_end')).message).toContain('记录已改好，但没有发布');
  } finally {
    quiet.mockRestore();
    await db.execute(sql.raw('drop trigger fail_import on domain_vocabularies; drop function fail_import()'));
  }
  expect(text(US)).toContain('tapered_pin_end');
  expect((await get('terms', 'terms')).candidates).toHaveLength(1);
  expect(await decide('conical_pin_tip', 'tapered_pin_end')).toEqual({ status: 200, message: undefined });
  expect((await get('terms', 'terms')).candidates).toEqual([]);
  await refused('conical_pin_tip', 'tapered_pin_end', '已经处理过');
});

it('上次没能发布，这次选了另一种处理方式时，补发布并说明，不当作成功', async () => {
  swap(SCHEMA, ', candidate: true', '');
  const result = await decide('conical_pin_tip', 'tapered_pin_end');
  expect([result.status, result.message]).toEqual([400, expect.stringContaining('上次已按另一种方式处理')]);
  expect((await get('terms', 'terms')).candidates).toEqual([]);
  expect(await shown()).toContain('圆锥销尖');
});

it('写入中途失败时还原已改的文件，不留临时文件和新建的目录', () => {
  const blocked = `${FAMILY}/blocked.yaml`;
  mkdirSync(copy.path(`${blocked}/x`), { recursive: true });
  const before = [files(), readdirSync(copy.path(FAMILY)), readdirSync(copy.path(`${DOMAIN}/records/patents`))];
  const changes = new Map<string, string | null>([[SCHEMA, '改过'], [`${DOMAIN}/records/patents/FAM-NEW/family.yaml`, '新的'], [blocked, '写不进去'], [US, null]]);
  expect(() => write(copy.root, changes)).toThrow('已还原，没有保存');
  expect([files(), readdirSync(copy.path(FAMILY)), readdirSync(copy.path(`${DOMAIN}/records/patents`))]).toEqual(before);
});

it('作为新用语：编号不变，专利记录不改，不再标候选', async () => {
  const before = text(US);
  expect((await decide('conical_pin_tip', null, false)).status).toBe(200);
  expect(text(US)).toBe(before);
  expect(await shown()).toContain('圆锥销尖');
  const { candidates, domains } = await get('terms', 'terms');
  expect(candidates).toEqual([]);
  expect(domains.flatMap((d) => d.terms).map((t) => t.id)).toContain('conical_pin_tip');
  await refused('conical_pin_tip', null, '已经处理过');
});

it('没确认范围相同、目标不对时不保存', async () => {
  await refused('conical_pin_tip', 'tapered_pin_end', '含义和范围完全相同才能并入', false);
  await refused('conical_pin_tip', 'no_such', '已不存在');
  await refused('no_such', null, '已经处理过');
  await refused('two_leaves', 'tapered_pin_end', '已经处理过');
});

it('是对方所含的零件、对方也是候选、对方属于另一品类时不能并入', async () => {
  swap(SCHEMA, 'includes: ["光轴销", ', 'includes: ["光轴销", "圆锥销尖", ');
  swap(SCHEMA, CANDIDATE, `${CANDIDATE}  - {id: pin_cap, kind: "零件", name: "销帽", key: true, candidate: true}\n`);
  swap(COMMON_TERMS, 'structure_terms:\n', 'structure_terms:\n  - {id: washer, kind: "零件", name: "垫圈", key: true, candidate: true}\n');
  await importLibrary(db, readLibrary(copy.root));
  await refused('conical_pin_tip', 'pin_joins_leaves', '所含的零件');
  await refused('conical_pin_tip', 'pin_cap', '也是候选用语');
  await refused('washer', 'two_leaves', '属于另一品类');
});

it('现有记录不合格，或正在抓取时，不保存', async () => {
  await withFetchLock(db, () => refused('conical_pin_tip', null, '正在抓取或改动记录'));
  swap(US, 'total_claims_count: 5', 'total_claims_count: 4');
  await refused('conical_pin_tip', null, '权利要求总数应为 5');
});

it('不在采集环境时没有这些接口', async () => {
  const customer = signedIn(buildApp({ db, resolveTerm: () => Promise.reject(new Error('不应调用')) }), db);
  expect((await customer.inject({ url: '/api/terms' })).statusCode).toBe(404);
  expect((await customer.inject({ method: 'PUT', url: '/api/terms/conical_pin_tip', payload: { into: null, sameScope: false } })).statusCode).toBe(404);
  await customer.close();
});
