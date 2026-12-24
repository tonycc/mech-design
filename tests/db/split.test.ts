import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, listUnplaced, migrateAll } from '@mech-design/server';
import { MODEL_STEPS, StructureTerm } from '@mech-design/shared';
import { checkLibrary, fetchFamily, importLibrary, readLibrary, retryMissing, splitWaiting, storeOutcome } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN } from '../library.ts';
import { sampleApps, Site } from '../patent-site.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let site: Site;
let model: Model;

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

/** 虚构的大模型：整条权利要求作一个要件，用语是新的 */
class Model {
  slots: string[] = ['pin_joint'];
  /** 这些文字出现在提问里时答错 */
  wrong: string | undefined;
  /** 从第几次调用起连不上 */
  downFrom = Infinity;
  asked: { step: string; model: string; prompt: string }[] = [];
  readonly fetch = (async (_: unknown, init: RequestInit) => {
    const { model, messages } = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
    const [system, prompt] = [messages[0]!.content, messages[1]!.content];
    const step = /"claims"/.test(system) ? 'split' : /"slots"/.test(system) ? 'slots' : 'review';
    this.asked.push({ step, model, prompt });
    if (this.asked.length >= this.downFrom) return new Response('', { status: 500 });
    const answer = step === 'slots' ? { slots: this.slots }
      : step === 'review' ? { elements: [...prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => ({ id: m[1], ok: true })) }
      : {
          claims: this.wrong && prompt.includes(this.wrong) ? [] : [...prompt.matchAll(/【权利要求 (\d+)】\n(.+)/g)].map((m) => ({ claim_no: Number(m[1]), elements: [{ quote: m[2], feature: '铰链有两片页板和油杯', terms: ['two_leaves', 'cup'] }] })),
          new_terms: [{ id: 'cup', kind: '零件', name: '油杯' }],
        };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] });
  }) as typeof fetch;
}
async function useModels(review = 'model-b') {
  const rows = await db.insert(c.modelSettings).values([
    { name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }, { name: '乙', api: 'openai', url: 'https://llm.example.test/v1', model: review },
  ]).returning();
  await db.insert(c.modelSteps).values(MODEL_STEPS.map((step) => ({ step, modelId: rows[step === 'review' ? 1 : 0]!.id })));
}
beforeEach(async () => {
  await db.execute(sql`truncate data_sources, ingest_jobs, fetch_attempts, raw_files, pending_fetches, unplaced_families, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  copy = new Copy();
  site = new Site(sampleApps());
  model = new Model();
});
afterEach(() => copy.dispose());

const DIR = `${DOMAIN}/records/patents/FAM-US16000001`;
const record = (id: string) => parse(readFileSync(copy.path(`${DIR}/${id}.yaml`), 'utf8'));
const split = () => ({ secret: undefined, call: { fetch: model.fetch } });
const options = () => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async () => {} }, split: split() });
const waiting = (only: string[] = [], again = false, spoil?: { kind: 'missing' | 'dependent'; always: boolean }) => splitWaiting({ db, root: copy.root, ...split(), spoil }, only, again);
const hinge = { domain: 'demo-hinge' };
const placed = { ...hinge, slots: ['pin_joint'] };
const FAM = 'FAM-US16000001';
async function get<K extends keyof Api>(path: string, collection = true): Promise<Api[K]> {
  await importLibrary(db, readLibrary(copy.root));
  const app = buildApp({ db, collection });
  try {
    return (await app.inject({ url: `/api/${path}` })).json<Api[K]>();
  } finally {
    await app.close();
  }
}
const errors = () => checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'error');

it('新家族只指明品类：拆解、标注部位后写入，按部位能查到', async () => {
  await useModels();
  const { state } = await fetchFamily('US10000001B2', options(), hinge);
  expect(state).toBe('done');
  for (const id of ['US16000001', 'JP2019000001', 'DE102020000001.2', 'CN202010000001.5']) {
    expect(record(id)).toMatchObject({ parse_state: 'elements_done', domain_slots: { 'demo-hinge': ['pin_joint'] } });
    expect(record(id).same_model_review).toBeUndefined();
  }
  expect(record('JP2019000001').independent_claims[0].elements).toEqual([{ id: 'JP-C1-F1', source_clause_quote: '二枚の羽根と軸とを備える蝶番。', feature: '铰链有两片页板和油杯', structure_terms: ['two_leaves', 'cup'] }]);
  expect(errors()).toEqual([]);
  // 六件都用到，只新增一条候选用语
  const schema = readFileSync(copy.path(`${DOMAIN}/domain_schema.yaml`), 'utf8');
  expect(schema.match(/candidate: true/g)).toHaveLength(1);
  expect(schema).toContain('{id: cup, kind: 零件, name: 油杯, key: true, candidate: true}');

  const page = await get<'patent'>('patents/US16000001');
  expect(page.claims[0]!.elements).toMatchObject([{ quote: 'A hinge comprising two leaves and a pin.', terms: ['两片页板', '油杯（候选）'] }]);
  expect(page.rights).toMatchObject([{ light: 'RED', reason: '已授权有效' }]);
  const list = await get<'patents'>('patents?domain=demo-hinge&slot=pin_joint&countries=US,JP');
  expect(list.families.map((f) => f.familyId)).toContain(FAM);
  expect(list.unplaced).toBe(0);
  // 都已拆完，不再调用
  const calls = model.asked.length;
  expect(await waiting([FAM])).toEqual({ done: [], failed: [], left: [] });
  expect(model.asked).toHaveLength(calls);
});

it('同一个模型复核时在记录和页面上标明', async () => {
  await useModels('MODEL-A');
  await fetchFamily('US10000001B2', options(), hinge);
  expect(record('US16000001').same_model_review).toBe(true);
  expect((await get<'patent'>('patents/US16000001')).patent.sameModelReview).toBe(true);
});

it('整个家族都标不出部位的不写入，列入待处理；指明部位后写入并移出', async () => {
  await useModels();
  model.slots = [];
  expect((await fetchFamily('US10000001B2', options(), hinge)).state).toBe('unplaced');
  expect(existsSync(copy.path(DIR))).toBe(false);
  expect(readFileSync(copy.path(`${DOMAIN}/domain_schema.yaml`), 'utf8')).not.toContain('candidate');
  expect(await listUnplaced(db)).toMatchObject([{ familyId: FAM, domainId: 'demo-hinge', request: 'US10000001B2', title: '铰链' }]);
  // 从另一件抓取仍是同一个家族，不重复列
  await fetchFamily('JP7000001B2', options(), hinge);
  expect(await listUnplaced(db)).toHaveLength(1);
  // 其他专利照常导入，并注明还有没列出的
  expect((await get<'patents'>('patents?domain=demo-hinge&slot=pin_joint&countries=US')).unplaced).toBe(1);
  expect((await get<'slot'>('slot?domain=demo-hinge&slot=pin_joint&countries=US')).unplaced).toBe(1);
  // 客户数据库没有这张表
  expect((await get<'slot'>('slot?domain=demo-hinge&slot=pin_joint&countries=US', false)).unplaced).toBe(0);

  expect((await fetchFamily('US10000001B2', options(), placed)).state).toBe('done');
  expect(await listUnplaced(db)).toEqual([]);
});

it('没有设置模型：指明部位的照常发布，拆解停下并说明；没指明的不写入', async () => {
  await expect(fetchFamily('US10000001B2', options(), hinge)).rejects.toThrow(/“拆解要件”还没有设置大模型[\s\S]*--slots/);
  expect(existsSync(copy.path(DIR))).toBe(false);
  await fetchFamily('US10000001B2', options(), placed);
  const result = await waiting([FAM]);
  expect(result).toMatchObject({ done: [], failed: [], error: expect.stringContaining('还没有设置大模型') });
  expect(result.left).toHaveLength(6);
  expect(record('US16000001')).toMatchObject({ parse_state: 'not_split' });
  expect(record('US16000001').split_problem).toBeUndefined();
});

it('没有通过的标为未拆解并写明原因，不再自动拆；点名后重拆', async () => {
  await useModels();
  model.wrong = '二枚の羽根';
  await fetchFamily('US10000001B2', options(), placed);
  const first = await waiting([FAM]);
  expect([first.done.length, first.failed.map((f) => f.docId)]).toEqual([5, ['JP2019000001']]);
  expect(record('JP2019000001')).toMatchObject({ parse_state: 'not_split', split_problem: expect.stringContaining('漏拆了独立权利要求 1') });
  const page = await get<'patent'>('patents/JP2019000001');
  expect(page.rights).toMatchObject([{ light: 'YELLOW', reason: '疑似失效，未查册，未拆解' }]);
  expect(page.patent.splitProblem).toContain('漏拆了独立权利要求 1');
  // 指明的部位只在输入的那一件上，其余由模型补标
  expect(record('JP2019000001').domain_slots).toEqual({ 'demo-hinge': ['pin_joint'] });

  const calls = model.asked.length;
  await waiting([FAM]);
  expect(model.asked).toHaveLength(calls);
  model.wrong = undefined;
  await expect(waiting(['JP7000009B2'], true)).rejects.toThrow('库里没有 JP7000009B2');
  expect((await waiting(['JP7000001B2'], true)).done).toEqual(['JP2019000001']);
  expect(record('JP2019000001')).toMatchObject({ parse_state: 'elements_done' });
  expect(record('JP2019000001').split_problem).toBeUndefined();
  expect(errors()).toEqual([]);
});

it('验收用的改坏：一直混入从属特征的标为未拆解，不影响同族其他件', async () => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  expect((await waiting(['US10000001B2'], true, { kind: 'dependent', always: true })).failed).toMatchObject([{ docId: 'US16000001', problem: expect.stringContaining('DEPENDENT_CLAIM_POLLUTION') }]);
  expect((await waiting(['US10000001B2'], true, { kind: 'missing', always: false })).done).toEqual(['US16000001']);
});

it('中途连不上时，拆好的都已保留，没拆的不写原因', async () => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  // 第一件最多用 3 次，第二件没拆完就断开
  model.downFrom = 4;
  const result = await waiting([FAM]);
  expect([result.done.length, result.left.length, result.error]).toEqual([1, 5, expect.stringContaining('对方服务出错')]);
  for (const id of result.left) expect(record(id).split_problem).toBeUndefined();
  model.downFrom = Infinity;
  expect((await waiting([FAM])).done).toEqual(result.left);
});

it('没指明部位的新家族中途断开，标出部位的先写入，其余以后再拆', async () => {
  await useModels();
  model.downFrom = 4;
  const { state, notes } = await fetchFamily('US10000001B2', options(), hinge);
  expect([state, notes.join()]).toEqual(['done', expect.stringContaining('拆解中途停下')]);
  const all = readLibrary(copy.root).families.find((f) => f.record.family_id === FAM)!.patents.map((p) => p.record);
  expect(all.map((r) => r.parse_state).sort()).toEqual(['elements_done', ...Array(all.length - 1).fill('not_split')]);
  expect(all.every((r) => r.split_problem === undefined)).toBe(true);
  model.downFrom = Infinity;
  expect((await waiting([FAM])).done).toHaveLength(all.length - 1);
  // 一件都没标出部位时不写入
  await db.execute(sql`truncate unplaced_families`);
  copy.remove(DIR);
  model.downFrom = 1;
  await expect(fetchFamily('US10000001B2', options(), hinge)).rejects.toThrow('家族还没有写入');
  expect(existsSync(copy.path(DIR))).toBe(false);
});

it('先处理的一件没写成时，它新增的用语仍随同族其他件写入', async () => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  const cup = StructureTerm.parse({ id: 'cup', kind: '零件', name: '油杯', key: true, candidate: true });
  const outcome = (claim: string, id: string, terms: StructureTerm[]) => ({ slots: [], terms, claims: [{ claim_no: 1, elements: [{ id, source_clause_quote: claim, feature: '铰链', structure_terms: ['cup'] }] }] });
  const store = (id: string, o: ReturnType<typeof outcome>) => storeOutcome(copy.root, id, o, false, () => {}, [cup]);
  expect(store('JP2019000001', outcome('不在原文里', 'JP-C1-F1', [cup]))).toContain('没有通过记录检查');
  expect(readFileSync(copy.path(`${DOMAIN}/domain_schema.yaml`), 'utf8')).not.toContain('油杯');
  expect(store('US16000001', outcome('A hinge comprising two leaves and a pin.', 'US-C1-F1', []))).toBeUndefined();
  expect([record('JP2019000001').parse_state, record('US16000001').parse_state]).toEqual(['not_split', 'elements_done']);
  expect(errors()).toEqual([]);
});

it('只补说明书时保留没有通过的原因；换了文本后去掉，可以重新拆', async () => {
  await useModels();
  site.partial.add('DE102020000001B4');
  await fetchFamily('US10000001B2', options(), placed);
  const failed = { split_problem: '漏拆了独立权利要求 1' };
  copy.edit(`${DIR}/DE102020000001.2.yaml`, (d) => Object.assign(d, failed));
  site.partial.clear();
  await retryMissing(options(), true);
  expect(record('DE102020000001.2')).toMatchObject(failed);

  const cn = site.apps[1]!;
  copy.edit(`${DIR}/CN202010000001.5.yaml`, (d) => Object.assign(d, failed));
  cn.publications.push('CN111000001C');
  await db.delete(c.rawFiles);
  await fetchFamily('CN111000001B', options());
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001C' });
  expect(record('CN202010000001.5').split_problem).toBeUndefined();
  expect(await db.select().from(c.ingestJobs).where(eq(c.ingestJobs.state, 'failed'))).toEqual([]);
});
