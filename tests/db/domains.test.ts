import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, lockDomains, migrateAll, schema } from '@mech-design/server';
import type { Role } from '@mech-design/shared';
import { addTerms, domainManager, importPatentList, loadLibrary, openLibrary, uploadFile, withRecords, writeRecords } from '@mech-design/wiki-compiler';
import { fetchFamily } from '../held.ts';
import { Copy, DOMAIN, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';
import { sampleApps, Site } from '../patent-site.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !(await hasPgroonga(admin.db)), collection: true });
});
afterAll(async () => {
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});
beforeEach(async () => {
  await db.execute(sql`truncate review_items, uploaded_files, data_sources, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, patent_pdfs, pending_fetches, unplaced_families, label_failures, records_commits, domain_vocabularies, patent_documents, patent_coverage, design_knowledge, wiki_pages restart identity cascade`);
  copy = new Copy(db);
});
afterEach(() => copy.dispose());

const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const US = `${FAMILY}/US90000001.yaml`;
const END_STOP = { id: 'end_stop', name: '开度限位' };
const LATCH = { id: 'demo-latch', name: '插销（虚构示例）', slot: { id: 'bolt_guide', name: '插杆导向' } };
const publish = () => copy.save();
const text = (file: string) => readFileSync(copy.path(file), 'utf8');
const slotsIn = (file = SCHEMA) => parse(text(file)).component_slots;
async function call<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload: object = {}, role: Role = 'platform_lead'): Promise<{ status: number; body: T }> {
  const app = signedIn(buildApp({ db, collection: true, runsJobs: true, domainManager: domainManager({ db, root: copy.root }) }), db, role);
  try {
    const r = await app.inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload }) });
    return { status: r.statusCode, body: r.json<T>() };
  } finally {
    await app.close();
  }
}
const ok = async (...args: Parameters<typeof call>) => {
  const { status, body } = await call(...args);
  expect([status, body.message]).toEqual([200, undefined]);
  return body;
};
const refused = async (...args: Parameters<typeof call>) => {
  const { status, body } = await call(...args);
  expect(status).toBe(400);
  return body.message as string;
};
const list = async (): Promise<Api['domains']> => ok('GET', 'domains');
const catalog = async () => (await ok('GET', 'catalog')).domains.map((d: any) => [d.id, d.name, d.slots.map((s: any) => s.name)]);
/** 换成什么都没有的系统 */
const empty = async () => {
  await db.execute(sql`truncate library_records, library_history, library_state, domain_vocabularies, patent_documents, patent_coverage, design_knowledge, wiki_pages cascade`);
  for (const dir of ['common', 'domains']) rmSync(join(copy.root, dir), { recursive: true, force: true });
  return openLibrary({ db, root: copy.root });
};

it('空系统：能启动，新建第一个品类后就能导入专利；删掉唯一的空品类后又回到空的', async () => {
  await copy.save();
  expect((await empty())?.written).toMatchObject({ patents: 0, vocabularies: 1 });
  expect(await list()).toEqual([]);
  await ok('POST', 'domains', LATCH);
  await copy.pull();
  expect(parse(text('domains/demo-latch/domain_schema.yaml'))).toMatchObject({ name: LATCH.name, component_slots: [LATCH.slot], structure_terms: [] });
  expect(await list()).toEqual([{ id: 'demo-latch', name: LATCH.name, terms: 0, removable: true, slots: [{ ...LATCH.slot, families: 0, knowledge: 0, removable: false, kept: '每个品类至少要有一个部位' }] }]);
  await ok('DELETE', 'domains/demo-latch');
  expect(existsSync(copy.path('domains/demo-latch'))).toBe(false);
  expect(await list()).toEqual([]);

  await ok('POST', 'domains', LATCH);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  const site = new Site(sampleApps());
  await fetchFamily('US10000001B2', { db, root: copy.root, tools: { fetch: site.fetch, sleep: async () => {} } }, { domain: 'demo-latch', slots: ['bolt_guide'] });
  await publish();
  expect((await list())[0]).toMatchObject({ removable: false, slots: [{ families: 1 }] });
  // 拆解时登记候选用语，新品类的用语表是空的
  await withRecords(db, async (alive) => {
    const place = { db, root: copy.root, alive };
    const [library, changes] = [await loadLibrary(place), new Map()];
    addTerms(library, changes, 'demo-latch', [{ id: 'bolt', kind: '零件', name: '插杆', synonyms: [], includes: [], key: true }]);
    await writeRecords(place, library, changes, { action: '拆解' });
  });
  expect(parse(text('domains/demo-latch/domain_schema.yaml')).structure_terms).toMatchObject([{ id: 'bolt', kind: '零件', name: '插杆', key: true, candidate: true }]);
});

it('增加部位：立即生效；以前入库的家族列入待补标', async () => {
  await publish();
  expect(await ok('POST', 'domains/demo-hinge/slots', END_STOP)).toEqual({ unchecked: 1 });
  expect(await catalog()).toContainEqual(['demo-hinge', '合页（虚构示例）', ['销轴连接', '开度限位']]);
  expect((await ok('GET', 'review')).labels).toMatchObject([{ domain: 'demo-hinge', families: [{ familyId: 'FAM-DEMO', slots: ['开度限位'] }] }]);
  const [hinge] = await list();
  expect(hinge!.slots).toMatchObject([{ id: 'pin_joint', families: 1, removable: false, kept: expect.stringContaining('已有 1 个专利家族') }, { ...END_STOP, families: 0, knowledge: 0, removable: true }]);
  expect(hinge).toMatchObject({ removable: false, kept: expect.stringMatching(/^已有 1 个专利家族、\d+ 条设计知识/) });
  expect(hinge!.slots[1]).not.toHaveProperty('kept');
});

it('改名：编号不变，页面换成新名称；只改大小写也可以', async () => {
  await publish();
  await ok('POST', 'domains/demo-hinge/slots', { id: 'end_stop', name: 'Stop' });
  await ok('PUT', 'domains/demo-hinge/slots/end_stop', { name: 'STOP' });
  await ok('PUT', 'domains/demo-hinge/slots/pin_joint', { name: ' 销轴配合 ' });
  await ok('PUT', 'domains/demo-hinge', { name: '合页' });
  expect(await catalog()).toContainEqual(['demo-hinge', '合页', ['销轴配合', 'STOP']]);
  expect(slotsIn()).toEqual([{ id: 'pin_joint', name: '销轴配合' }, { id: 'end_stop', name: 'STOP' }]);
  expect((await db.select().from(schema.wikiPages)).find((p) => p.slug === 'slot/demo-hinge/pin_joint')).toMatchObject({ title: '销轴配合', body: expect.stringContaining('销轴配合') });
  // 没有改动的不记入修改历史
  const before = await db.$count(schema.libraryHistory);
  await ok('PUT', 'domains/demo-hinge', { name: '合页' });
  expect(await db.$count(schema.libraryHistory)).toBe(before);
});

it('名称或编号重复、不合规的不保存，写明原因', async () => {
  await publish();
  await ok('POST', 'domains', LATCH);
  const before = [text(SCHEMA), text('domains/demo-latch/domain_schema.yaml')];
  const slot = (x: object) => refused('POST', 'domains/demo-hinge/slots', { ...END_STOP, ...x });
  const domain = (x: object) => refused('POST', 'domains', { id: 'demo-lock', name: '锁（虚构示例）', slot: END_STOP, ...x });
  expect(await slot({ name: '销轴连接' })).toBe('名称与已有的部位“销轴连接”相同，请换一个');
  expect(await slot({ name: 'pin_joint' })).toContain('相同，请换一个');
  expect(await slot({ id: 'pin_joint' })).toBe('部位编号 pin_joint 已被使用，请换一个');
  expect(await slot({ name: '  ' })).toBe('请填写部位名称');
  expect(await slot({ name: '甲｜乙' })).toContain('不能有换行或竖线');
  expect(await slot({ id: 'end-stop' })).toContain('只能用小写字母、数字和下划线');
  expect(await slot({ id: '../x' })).toContain('以小写字母开头');
  expect(await domain({ name: LATCH.name })).toBe(`名称与已有的品类“${LATCH.name}”相同，请换一个`);
  expect(await domain({ name: '通用' })).toContain('相同，请换一个');
  expect(await domain({ id: 'demo-latch' })).toBe('品类编号 demo-latch 已被使用，请换一个');
  expect(await domain({ id: 'common' })).toContain('留给通用内容');
  expect(await domain({ id: '../../x' })).toContain('以小写字母开头');
  expect(await domain({ slot: { id: 'end-stop', name: '导向' } })).toContain('只能用小写字母、数字和下划线');
  expect(await refused('PUT', 'domains/demo-latch', { name: '合页（虚构示例）' })).toContain('相同，请换一个');
  expect([text(SCHEMA), text('domains/demo-latch/domain_schema.yaml')]).toEqual(before);
  for (const [method, path, body] of [['PUT', 'domains/none', { name: '甲' }], ['PUT', 'domains/common', { name: '甲' }], ['PUT', 'domains/demo-hinge/slots/none', { name: '甲' }], ['POST', 'domains/none/slots', END_STOP], ['DELETE', 'domains/common', {}], ['DELETE', 'domains/demo-hinge/slots/none', {}]] as const) {
    expect((await call(method, path, body)).status, path).toBe(404);
  }
});

it('编号留空自动生成：部位编号在所有品类里不重复；删掉的、与名称相同的都不用', async () => {
  await publish();
  const slotIds = async (id: string) => (await list()).find((d) => d.id === id)!.slots.map((s) => s.id);
  expect(await ok('POST', 'domains', { name: '甲', slot: { name: '一' } })).toEqual({ id: 'domain-0001' });
  expect(await ok('POST', 'domains', { name: '乙', id: ' ', slot: { name: '一', id: '' } })).toEqual({ id: 'domain-0002' });
  await ok('POST', 'domains/demo-hinge/slots', { name: '限位', id: '' });
  expect([await slotIds('domain-0001'), await slotIds('domain-0002'), await slotIds('demo-hinge')]).toEqual([['slot_0001'], ['slot_0002'], ['pin_joint', 'slot_0003']]);

  await ok('DELETE', 'domains/domain-0002');
  await ok('DELETE', 'domains/demo-hinge/slots/slot_0003');
  await ok('PUT', 'domains/domain-0001/slots/slot_0001', { name: 'slot_0004' });
  await ok('PUT', 'domains/domain-0001', { name: 'domain-0003' });
  expect(await ok('POST', 'domains', { name: '丙', slot: { name: '一' } })).toEqual({ id: 'domain-0004' });
  expect(await slotIds('domain-0004')).toEqual(['slot_0005']);
  // 自己填的照用
  expect(await ok('POST', 'domains', LATCH)).toEqual({ id: 'demo-latch' });
});

it('还有内容的不能删除', async () => {
  await publish();
  await ok('POST', 'domains/demo-hinge/slots', END_STOP);
  const removeSlot = (id = 'end_stop') => refused('DELETE', `domains/demo-hinge/slots/${id}`);
  expect(await removeSlot('pin_joint')).toBe('不能删除“销轴连接”：已有专利');
  expect(await refused('DELETE', 'domains/demo-hinge')).toContain('已有专利');

  // 只有设计知识、采集记录或结构选项写着它
  const kept = text(`${DOMAIN}/records/knowledge/basics.yaml`);
  copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.knowledge[0].applies_to = { component_slots: ['pin_joint', 'end_stop'], architectures: [] }; });
  await publish();
  expect(await removeSlot()).toContain('已有设计知识');
  expect((await list())[0]!.slots[1]).toMatchObject({ knowledge: 1, removable: false, kept: '已有 1 条设计知识' });
  const covered = text(`${DOMAIN}/records/coverage.yaml`);
  copy.write(`${DOMAIN}/records/knowledge/basics.yaml`, kept).edit(`${DOMAIN}/records/coverage.yaml`, (d) => { d.coverage.push({ ...d.coverage[1], component_slot: 'end_stop' }); });
  await publish();
  expect(await removeSlot()).toContain('已有采集记录');
  const [hinge] = await list();
  expect(hinge!.kept).toMatch(/、3 条采集记录$/);
  expect(hinge!.slots.map((s) => s.kept)).toEqual([expect.stringMatching(/、2 条采集记录$/), '已有 1 条采集记录']);
  copy.write(`${DOMAIN}/records/coverage.yaml`, covered).edit(SCHEMA, (d) => { d.structure_options[0].component_slots.push('end_stop'); });
  await publish();
  expect(await removeSlot()).toContain('已有结构选项');
  copy.edit(SCHEMA, (d) => { d.structure_options[0].component_slots.pop(); });

  // 任务和待处理的结论只在采集库里
  const [job] = await db.insert(c.ingestJobs).values({ kind: 'fetch', request: 'US1', state: 'queued', step: 'check' }).returning();
  expect(await removeSlot()).toContain('还有任务没有做完');
  await db.update(c.ingestJobs).set({ state: 'failed', place: { domain: 'demo-hinge', slots: ['end_stop'] } });
  expect(await removeSlot()).toContain('有失败的任务指定了它');
  await db.update(c.ingestJobs).set({ state: 'closed' });
  expect(job).toBeDefined();
  await db.insert(c.reviewItems).values({ title: '一条结论', reason: '没有通过检查', draft: { domain: 'demo-hinge', record: { kind: 'mechanism', statement: '甲', credibility: '论文', applies_to: { component_slots: ['end_stop'], architectures: [] } } } });
  expect(await removeSlot()).toContain('有待处理的结论写着它');
  await db.delete(c.reviewItems);
  await db.insert(c.recordChanges).values({ kind: 'coverage', target: 'demo-hinge/end_stop/DE', title: '德国', payload: {} as never, baseHash: 'x', proposedBy: '甲', proposedOn: '2026-12-28' });
  expect(await removeSlot()).toContain('有待发布的采集记录');
  await db.delete(c.recordChanges);
  await ok('DELETE', 'domains/demo-hinge/slots/end_stop');
  expect(slotsIn()).toHaveLength(1);
});

it('没有内容的品类：最后一个部位不能单独删，目录里有别的文件或上传过文件的不能删，也不动那些文件', async () => {
  await publish();
  await ok('POST', 'domains', LATCH);
  expect(await refused('DELETE', 'domains/demo-latch/slots/bolt_guide')).toBe('不能删除“插杆导向”：每个品类至少要有一个部位');
  const raw = copy.path('domains/demo-latch/raw/documents/REF-001.txt');
  mkdirSync(copy.path('domains/demo-latch/raw/documents'), { recursive: true });
  writeFileSync(raw, '虚构原件');
  expect(await refused('DELETE', 'domains/demo-latch')).toBe(`不能删除“${LATCH.name}”：domains/demo-latch/ 里还有文件：domains/demo-latch/raw/documents/REF-001.txt`);
  expect(existsSync(raw)).toBe(true);
  rmSync(raw);
  await db.insert(c.uploadedFiles).values({ refId: 'REF-001', domainId: 'demo-latch', kind: 'paper', title: '虚构文献', sourceUrl: 'https://example.test/' } as typeof c.uploadedFiles.$inferInsert);
  expect(await refused('DELETE', 'domains/demo-latch')).toContain('已有上传的文件或登记的出处');
  await db.delete(c.uploadedFiles);
  // 人写在品类定义里的内容
  const file = 'domains/demo-latch/domain_schema.yaml';
  copy.edit(file, (d) => { d.parameters = [{ id: 'bolt_length', name: '插杆长度', type: 'number', unit: 'mm' }]; });
  expect(await refused('DELETE', 'domains/demo-latch')).toContain('有导入的 parameters');
  copy.edit(file, (d) => { delete d.parameters; });
  // 以前的版本留下的文件和空目录不挡住删除
  mkdirSync(join(copy.root, 'domains/demo-latch/records/knowledge'), { recursive: true });
  mkdirSync(join(copy.root, 'domains/demo-latch/wiki'), { recursive: true });
  writeFileSync(join(copy.root, 'domains/demo-latch/wiki/legal_status.md'), '旧页面');
  await ok('DELETE', 'domains/demo-latch');
  expect(existsSync(copy.path('domains/demo-latch'))).toBe(false);
  expect(await catalog()).not.toContainEqual(expect.arrayContaining(['demo-latch']));
});

it('删掉部位后用同一编号再建，仍列入待补标', async () => {
  await publish();
  await ok('POST', 'domains/demo-hinge/slots', END_STOP);
  const { family, patent } = (() => { const f = copy.library().families[0]!; return { family: f, patent: f.patents.map((p) => p.where) }; })();
  // 全家族都按它判断过，没有一件涉及它
  const { markChecked } = await import('../../packages/wiki-compiler/src/unchecked-slots.ts');
  for (const [i, where] of patent.entries()) copy.edit(where, (d) => { Object.assign(d, markChecked(family.patents[i]!, 'demo-hinge', ['pin_joint', 'end_stop'])); });
  await publish();
  expect((await ok('GET', 'review')).labels).toEqual([]);
  await db.insert(c.labelFailures).values({ domainId: 'demo-hinge', familyId: 'FAM-DEMO', slots: ['end_stop'], reason: '没有标成' });
  await ok('DELETE', 'domains/demo-hinge/slots/end_stop');
  expect(await db.select().from(c.labelFailures)).toEqual([]);
  expect(await ok('POST', 'domains/demo-hinge/slots', { id: 'end_stop', name: '另一种限位' })).toEqual({ unchecked: 1 });
  expect(parse(text(US)).slots_checked).toEqual({ 'demo-hinge': ['pin_joint'] });
});

it('保存不成功时，什么都不变', async () => {
  await publish();
  await ok('POST', 'domains', LATCH);
  const file = 'domains/demo-latch/domain_schema.yaml';
  const before = text(file);
  await db.execute(sql`create function refuse_write() returns trigger language plpgsql as $$ begin raise exception '写不进去'; end $$`);
  await db.execute(sql`create trigger refuse_write before insert or update or delete on domain_vocabularies for each statement execute function refuse_write()`);
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await refused('DELETE', 'domains/demo-latch')).toContain('品类与部位没有改动');
    expect(await refused('POST', 'domains', { ...LATCH, id: 'demo-lock', name: '锁' })).toContain('品类与部位没有改动');
  } finally {
    quiet.mockRestore();
    await db.execute(sql`drop trigger refuse_write on domain_vocabularies`);
    await db.execute(sql`drop function refuse_write()`);
  }
  expect(text(file)).toBe(before);
  expect(existsSync(copy.path('domains/demo-lock'))).toBe(false);
  expect(await db.select().from(schema.domainVocabularies)).toHaveLength(3);
});

it('正在删除品类时上传或导入清单：等删除完再确认，品类没有了就不保存，也不留下目录', async () => {
  await publish();
  await ok('POST', 'domains', LATCH);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  const place = { db, root: copy.root, runsJobs: true };
  let waiting!: Promise<PromiseSettledResult<unknown>[]>;
  await db.transaction(async (tx) => {
    await lockDomains(tx, 'removing');
    waiting = Promise.allSettled([
      uploadFile(place, { kind: 'patent', domain: 'demo-latch', slots: [], publication: 'US10000001B2', fileName: 'a.txt', contentBase64: Buffer.from('虚构原件').toString('base64') } as Parameters<typeof uploadFile>[1], { by: '测试账号', on: '2026-12-28' }),
      importPatentList(place, { domain: 'demo-latch', slots: [], numbers: 'US10000001B2', query: '虚构检索式' }, { by: '示例负责人', on: '2026-01-01' }),
    ]);
    // 两个都已通过最初的检查，正等着锁
    await vi.waitFor(async () => {
      const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`);
      expect(rows[0]!.n).toBe(2);
    }, 5_000);
    await tx.delete(schema.libraryRecords).where(eq(schema.libraryRecords.id, 'demo-latch'));
    await tx.update(schema.libraryState).set({ revision: sql`revision + 1`, rules: '' });
  });
  for (const r of await waiting) expect(r).toMatchObject({ status: 'rejected', reason: { message: '没有品类 demo-latch' } });
  expect(existsSync(copy.path('domains/demo-latch'))).toBe(false);
  expect([await db.$count(c.uploadedFiles), await db.$count(c.ingestJobs)]).toEqual([0, 0]);
});

it('只有平台负责人能管理', async () => {
  await publish();
  for (const [method, path] of [['GET', 'domains'], ['POST', 'domains'], ['PUT', 'domains/demo-hinge'], ['DELETE', 'domains/demo-hinge'], ['POST', 'domains/demo-hinge/slots'], ['PUT', 'domains/demo-hinge/slots/pin_joint'], ['DELETE', 'domains/demo-hinge/slots/pin_joint']] as const) {
    expect((await call(method, path, {}, 'engineer')).status, `${method} ${path}`).toBe(403);
  }
});
