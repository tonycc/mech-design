import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, listUnplaced, migrateAll, withFetchLock } from '@mech-design/server';
import { MODEL_STEPS } from '@mech-design/shared';
import { checkLibrary, fetchFamily, importLibrary, readLibrary, retryMissing, splitFetched, splitWaiting } from '@mech-design/wiki-compiler';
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
  /** 按步骤和原文决定这一次怎么答，优先于正常回答 */
  special: ((step: string, prompt: string) => Response | undefined) | undefined;
  asked: { step: string; model: string; prompt: string }[] = [];
  readonly fetch = (async (_: unknown, init: RequestInit) => {
    const { model, messages } = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
    const [system, prompt] = [messages[0]!.content, messages[1]!.content];
    const step = /"claims"/.test(system) ? 'split' : /"slots"/.test(system) ? 'slots' : 'review';
    this.asked.push({ step, model, prompt });
    if (this.asked.length >= this.downFrom) return new Response('', { status: 500 });
    const special = this.special?.(step, prompt);
    if (special) return special;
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
  // 写入前只标注到第一处，不拆解
  expect(model.asked.map((a) => a.step)).toEqual(['slots']);
  expect((await waiting([FAM])).done).toHaveLength(6);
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
  expect(await waiting([FAM])).toEqual({ done: [], failed: [], unlabelled: [], skipped: [], left: [] });
  expect(model.asked).toHaveLength(calls);
});

it('同一个模型复核时在记录和页面上标明', async () => {
  await useModels('MODEL-A');
  await fetchFamily('US10000001B2', options(), hinge);
  await waiting([FAM]);
  expect(record('US16000001').same_model_review).toBe(true);
  expect((await get<'patent'>('patents/US16000001')).patent.sameModelReview).toBe(true);
});

it('整个家族都标不出部位的不写入，列入待处理；指明部位后写入并移出', async () => {
  await useModels();
  model.slots = [];
  expect((await fetchFamily('US10000001B2', options(), hinge)).state).toBe('unplaced');
  expect(existsSync(copy.path(DIR))).toBe(false);
  expect(readFileSync(copy.path(`${DOMAIN}/domain_schema.yaml`), 'utf8')).not.toContain('candidate');
  expect(await listUnplaced(db)).toMatchObject([{ familyId: FAM, domainId: 'demo-hinge', request: 'US10000001B2', title: '铰链', reason: '整个家族都标不出部位' }]);
  // 从另一件抓取仍是同一个家族，不重复列
  await fetchFamily('JP7000001B2', options(), hinge);
  expect(await listUnplaced(db)).toHaveLength(1);
  // 其他专利照常导入，并注明还有没列出的
  expect((await get<'patents'>('patents?domain=demo-hinge&slot=pin_joint&countries=US')).unplaced).toBe(1);
  expect((await get<'slot'>('slot?domain=demo-hinge&slot=pin_joint&countries=US')).unplaced).toBe(1);
  expect((await get<'structure'>('structures/ST-DEMO-001?countries=US')).unplaced).toBe(1);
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

const refuse = (status: number) => () => new Response('', { status });

it('连续两件连不上就停下；拆好的都已保留，没拆的不写原因', async () => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  // 第一件最多用 3 次，第二件没拆完就断开
  model.downFrom = 4;
  const result = await waiting([FAM]);
  expect([result.done.length, result.skipped.length, result.left.length, result.error]).toEqual([1, 2, 3, expect.stringContaining('对方服务出错')]);
  const rest = [...result.skipped.map((x) => x.docId), ...result.left];
  for (const id of rest) expect(record(id).split_problem).toBeUndefined();
  model.downFrom = Infinity;
  expect((await waiting([FAM])).done.sort()).toEqual(rest.sort());
});

it('对方不接受某几件的内容时跳过，不挡住其余的', async () => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  model.special = (step, prompt) => (step === 'split' && /铰链，包括/.test(prompt) ? refuse(400)() : undefined);
  const result = await waiting([FAM]);
  // 中国两件排在最前，内容相同
  expect([result.skipped.map((x) => x.docId), result.done.length, result.error]).toEqual([['CN202010000001.5', 'CN202110000002.6'], 4, undefined]);
  expect(record('CN202010000001.5').split_problem).toBeUndefined();
});

it('回答中断、原因不明的算调用问题，不记为拆解失败', async () => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  model.special = () => Response.json({ choices: [{ finish_reason: 'insufficient_system_resource', message: { content: '半' } }] });
  const result = await waiting(['US10000001B2']);
  expect([result.failed, result.skipped.length]).toEqual([[], 1]);
  expect(record('US16000001').split_problem).toBeUndefined();
});

it.each([['连不上', () => refuse(500)()], ['答非所问', () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '不确定' } }] })]])('标注部位时%s：先保存拆好的要件，以后只补标部位', async (_, broken) => {
  await useModels();
  await fetchFamily('US10000001B2', options(), placed);
  model.special = (step) => (step === 'slots' ? broken() : undefined);
  const result = await waiting(['JP2019000001']);
  expect(result).toMatchObject({ done: ['JP2019000001'], unlabelled: [{ docId: 'JP2019000001' }] });
  expect(record('JP2019000001')).toMatchObject({ parse_state: 'elements_done', slots_pending: true });
  expect(errors()).toEqual([]);
  model.special = undefined;
  model.asked = [];
  expect((await waiting(['JP2019000001'])).unlabelled).toEqual([]);
  expect(model.asked.map((a) => a.step)).toEqual(['slots']);
  expect(record('JP2019000001')).toMatchObject({ parse_state: 'elements_done', domain_slots: { 'demo-hinge': ['pin_joint'] } });
  expect(record('JP2019000001').slots_pending).toBeUndefined();
});

it('新家族标注没有完成的，不算标不出部位，也不写入', async () => {
  await useModels();
  for (const special of [() => refuse(500)(), () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '不确定' } }] })]) {
    model.special = special;
    await expect(fetchFamily('US10000001B2', options(), hinge)).rejects.toThrow(/标注部位没有完成[\s\S]*家族还没有写入/);
  }
  expect([existsSync(copy.path(DIR)), await listUnplaced(db)]).toEqual([false, []]);
});

it('没有可标注的权利要求时如实说明，不调用模型', async () => {
  await useModels();
  site.apps.splice(0, site.apps.length, { application: 'US29/000,001', publications: ['USD900001S1'], status: 'Active' });
  expect((await fetchFamily('USD900001S1', options(), hinge)).state).toBe('unplaced');
  expect([(await listUnplaced(db))[0]!.reason, model.asked.length]).toEqual(['没有可供标注的权利要求', 0]);
});

it('后台只拆这次才取到原文的；抢不到锁时留到下一轮', async () => {
  await useModels();
  site.broken.set('JP7000001B2', refuse(500));
  site.broken.set('DE102020000001B4', refuse(500));
  await fetchFamily('US10000001B2', options(), placed);
  site.broken.delete('JP7000001B2');
  const [first] = await retryMissing(options(), true);
  // 其余没拆的是以前留下的，不算
  expect(first!.fetched).toEqual(['JP2019000001']);
  expect((await retryMissing(options(), true))[0]!.fetched).toEqual([]);

  const queue = new Set([...first!.fetched, '已删除的']);
  const again = () => splitFetched({ db, root: copy.root, ...split() }, queue);
  await withFetchLock(db, async () => { await expect(again()).rejects.toThrow('正在抓取或改动记录'); });
  expect([...queue]).toEqual(['JP2019000001']);
  expect((await again())!.done).toEqual(['JP2019000001']);
  expect([queue.size, await again()]).toEqual([0, undefined]);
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
