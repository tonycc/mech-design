import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, holdConclusion, migrateAll, setKnowledgeEnabled, withFetchLock } from '@mech-design/server';
import { claimsHash, type ConclusionDraft, MODEL_STEPS, textHash } from '@mech-design/shared';
import { checkLibrary, fetchNow, importLibrary, type JobOptions, readLibrary, reviewer, runNext, uploadFile } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';
import { Model } from '../model.ts';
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
beforeEach(async () => {
  await db.execute(sql`truncate review_items, uploaded_files, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, pending_fetches, unplaced_families, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  copy = new Copy();
  site = new Site(sampleApps());
  model = new Model();
  await importLibrary(db, readLibrary(copy.root));
});
afterEach(() => copy.dispose());

async function useModels() {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values(MODEL_STEPS.map((step) => ({ step, modelId: row!.id })));
}
const options = (): JobOptions => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } } });
async function call<T = any>(method: 'GET' | 'POST' | 'PUT', path: string, payload: object = {}, runsJobs = true): Promise<{ status: number; body: T }> {
  const { root } = copy;
  const server = signedIn(buildApp({ db, collection: true, runsJobs, today: () => TODAY, reviewer: reviewer({ db, root, runsJobs }) }), db);
  try {
    const r = await server.inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload }) });
    return { status: r.statusCode, body: r.json<T>() };
  } finally {
    await server.close();
  }
}
const TODAY = '2026-12-01';
const US = `${FAMILY}/US90000001.yaml`;
const US_TEXT = `${FAMILY}/US90000001.text.json`;
const FAM = 'FAM-US16000001';
const DIR = `${DOMAIN}/records/patents/${FAM}`;
const text = (file: string) => readFileSync(copy.path(file), 'utf8');
const record = (file = US) => parse(text(file));
const patent = async (id = 'US90000001') => (await call<Api['patent']>('GET', `patents/${id}`)).body;
const review = async () => (await call<Api['review']>('GET', 'review')).body;
const jobs = () => db.select().from(c.ingestJobs).orderBy(asc(c.ingestJobs.id));
const errors = () => checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'error').map((i) => i.message);
const ok = async (method: 'POST' | 'PUT', path: string, payload: object = {}) => {
  const r = await call(method, path, payload);
  expect([r.status, r.body.message]).toEqual([200, undefined]);
  return r.body;
};
const refused = async (method: 'POST' | 'PUT', path: string, payload: object, message: string, runsJobs = true) => {
  const before = [text(US), text(US_TEXT), await db.select().from(c.reviewItems), await jobs()];
  const r = await call(method, path, payload, runsJobs);
  expect([r.status, r.body.message]).toEqual([400, expect.stringContaining(message)]);
  expect([text(US), text(US_TEXT), await db.select().from(c.reviewItems), await jobs()]).toEqual(before);
};
const act = async (action: string, id = 'US90000001') => ok(action === 'split' ? 'POST' : 'PUT', `patents/${id}/${action}`, { version: (await patent(id)).version });
const confirm = async (kind: string) => ok('PUT', 'patents/US90000001/claim-kinds', { version: (await patent()).version, kinds: [{ claimNo: 5, kind }] });
const handled = async () => (await review()).handled.map((h) => [h.action, h.target, h.handledBy, h.handledOn]);
const BY = '测试账号';
/** 样例里本来就有两件从没拆过、也没有任务 */
const splits = async () => (await review()).split.filter((p) => !['DE209000000004', 'EP90000003.1'].includes(p.docId));

describe('标为已核对和退回重拆', () => {
  it('类型都确认后才能标；记下登录的姓名和日期，重抓后仍在', async () => {
    expect((await patent()).patent).toMatchObject({ reviewedBy: null, reviewedOn: null });
    await refused('PUT', 'patents/US90000001/review', { version: (await patent()).version }, '权利要求 5 的类型还没有确认');
    await confirm('dependent');
    // 只确认为从属，不用重拆
    expect([record().parse_state, await jobs()]).toEqual(['elements_done', []]);
    // 核对人不接受页面传来的
    expect((await call('PUT', 'patents/US90000001/review', { version: (await patent()).version, by: '别人' })).status).toBe(400);
    await act('review');
    expect(record()).toMatchObject({ reviewed_by: BY, reviewed_on: TODAY });
    expect((await patent()).patent).toMatchObject({ reviewedBy: BY, reviewedOn: TODAY });
    expect(await handled()).toEqual([['reviewed', 'US90000001', BY, TODAY], ['kinds', 'US90000001', BY, TODAY]]);
    expect(await db.$count(c.backgroundProblems)).toBe(0);
    expect(errors()).toEqual([]);
  });

  it('看到的不是现在的内容时不能标；没有发布的改动随即发布', async () => {
    await confirm('dependent');
    const { version } = await patent();
    copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '改过的说明'; });
    await refused('PUT', 'patents/US90000001/review', { version }, '内容已经变了');
    expect((await patent()).claims[0]!.elements![0]).toMatchObject({ feature: '改过的说明' });
    await act('review');
  });

  it('退回后保留原来的要件但标明，不算已核对；没有模型时停下说明，设置后重试拆成', async () => {
    await confirm('dependent');
    await act('review');
    const old = record().independent_claims;
    const original = text(US_TEXT);
    await act('split');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claims: old });
    expect(record().reviewed_by).toBeUndefined();
    let page = await patent();
    expect(page.patent).toMatchObject({ parseState: 'not_split', reviewedBy: null, reviewedOn: null });
    expect(page.rights).toMatchObject([{ light: 'YELLOW' }]);
    expect(page.claims[0]!.elements).toHaveLength(2);
    expect(await jobs()).toMatchObject([{ kind: 'split', request: 'US90000001', familyId: 'FAM-DEMO', state: 'queued', step: 'split' }]);
    // 有任务在做的不列入待处理
    expect(await splits()).toEqual([]);

    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('还没有设置大模型') });
    expect(record()).toMatchObject({ elements_outdated: true, independent_claims: old });
    await useModels();
    await ok('POST', `jobs/${(await jobs())[0]!.id}/retry`);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    page = await patent();
    expect(page.patent).toMatchObject({ parseState: 'elements_done', sameModelReview: true, reviewedBy: null });
    expect(record().elements_outdated).toBeUndefined();
    expect(record().independent_claims.map((x: any) => x.elements.length)).toEqual([1, 1]);
    expect(text(US_TEXT)).toBe(original);
    expect((await handled())[0]).toEqual(['returned', 'US90000001', BY, TODAY]);
    expect(errors()).toEqual([]);
  });

  it('一直拆不成的保留原来的要件，列入待处理，不自动再拆；可以恢复原来的，也可以再拆', async () => {
    await useModels();
    await confirm('dependent');
    const old = record().independent_claims;
    await act('split');
    model.wrong = '【权利要求 1】';
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claims: old, split_problem: expect.any(String) });
    expect(await splits()).toMatchObject([{ docId: 'US90000001', splitProblem: record().split_problem }]);
    expect((await call<Api['todo']>('GET', 'todo')).body.review.map((r) => r.key)).toContain('split-US90000001');
    const asked = model.asked.length;
    expect(await runNext(options())).toBeUndefined();
    expect(model.asked).toHaveLength(asked);

    model.wrong = undefined;
    await act('split');
    expect(record().split_problem).toBeUndefined();
    // 排队期间标为已核对，等于撤回退回，任务不再调用模型
    await act('review');
    expect(record()).toMatchObject({ parse_state: 'elements_done', independent_claims: old, reviewed_by: BY });
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(model.asked).toHaveLength(asked);
    expect(record()).toMatchObject({ independent_claims: old, reviewed_by: BY });
  });

  it('只重拆点名的一件；拆成后任务中断再继续，不重复调用', async () => {
    await useModels();
    await fetchNow(options(), 'US10000001B2', { domain: 'demo-hinge', slots: ['pin_joint'] });
    model.asked = [];
    await act('split', 'US16000001');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(model.asked.filter((a) => a.step === 'split')).toHaveLength(1);
    const { length } = model.asked;
    await db.update(c.ingestJobs).set({ state: 'running', finishedAt: null }).where(eq(c.ingestJobs.kind, 'split'));
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(model.asked).toHaveLength(length);
  });

  it('任务正在运行时、不运行任务时都不改动；两人同时处理，只有一人成功', async () => {
    const { version } = await patent();
    await withFetchLock(db, () => refused('POST', 'patents/US90000001/split', { version }, '正在'));
    await refused('POST', 'patents/US90000001/split', { version }, '不运行任务', false);
    const results = await Promise.all([1, 2].map(() => call('POST', 'patents/US90000001/split', { version })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await jobs()).toHaveLength(1);
    expect((await call('PUT', 'patents/US1/review', { version })).status).toBe(404);
  });
});

it('发布失败时，文件、任务和处理记录都不变，如实说明；排除后再点就成功', async () => {
  const { version } = await patent();
  await db.execute(sql.raw(`create function fail_import() returns trigger language plpgsql as $$ begin raise exception '模拟导入失败'; end $$;
    create trigger fail_import before insert on domain_vocabularies execute function fail_import()`));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await refused('POST', 'patents/US90000001/split', { version }, '没有发布成功，记录已还原');
  } finally {
    quiet.mockRestore();
    await db.execute(sql.raw('drop trigger fail_import on domain_vocabularies; drop function fail_import()'));
  }
  expect((await patent()).version).toBe(version);
  await act('split');
});

it('排队期间专利换了编号：不重复列出，任务照样只拆这一件', async () => {
  await useModels();
  const [OLD, NEW] = ['DE209000000004', 'DE209000000004U1'];
  await act('split', OLD);
  copy.edit(`${FAMILY}/${OLD}.yaml`, (d) => { d.doc_id = NEW; }).edit(`${FAMILY}/${OLD}.text.json`, (d) => { d.doc_id = NEW; }).edit(`${FAMILY}/family.yaml`, (d) => { d.members = d.members.map((m: string) => (m === OLD ? NEW : m)); });
  for (const end of ['.yaml', '.text.json']) renameSync(copy.path(`${FAMILY}/${OLD}${end}`), copy.path(`${FAMILY}/${NEW}${end}`));
  await importLibrary(db, readLibrary(copy.root));
  expect((await review()).split.map((p) => p.docId)).not.toContain(NEW);
  expect((await call('PUT', `patents/${OLD}/review`, { version: '000000000000' })).status).toBe(404);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(model.asked.filter((a) => a.step === 'split')).toHaveLength(1);
  expect((await patent(NEW)).patent.parseState).toBe('elements_done');
});

describe('确认权利要求类型', () => {
  it('列出原文；确认为独立的重新拆解，全文文件不变，按确认后的类型显示', async () => {
    await useModels();
    expect((await review()).kinds).toMatchObject([{ docId: 'US90000001', claims: [{ claimNo: 5, text: 'The assembly of claim 3, wherein the leaves are steel.' }] }]);
    const original = text(US_TEXT);
    await refused('PUT', 'patents/US90000001/claim-kinds', { version: (await patent()).version, kinds: [{ claimNo: 2, kind: 'independent' }] }, '权利要求 2 不用确认类型');
    await confirm('independent');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claim_numbers: [1, 3, 5], to_confirm_claim_numbers: [], confirmed_claim_kinds: [{ claim_no: 5, kind: 'independent', confirmed_by: BY, confirmed_on: TODAY }] });
    // 原来的要件不全，不能直接恢复
    await refused('PUT', 'patents/US90000001/review', { version: (await patent()).version }, '还有独立权利要求没有拆解');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3, 5]);
    const page = await patent();
    expect(page.claims.find((x) => x.claimNo === 5)).toMatchObject({ kind: 'independent', refersTo: [3], elements: [expect.anything()] });
    expect([text(US_TEXT), (await review()).kinds, errors()]).toEqual([original, [], []]);
    expect((await review()).handled[0]).toMatchObject({ action: 'kinds', detail: '权利要求 5 独立' });
  });
});

describe('解析失败的', () => {
  it('不能确认类型或拆解，仍是解析失败，只列在未取全里', async () => {
    copy.edit(US, (d) => { d.parse_state = 'failed'; d.independent_claims = []; });
    await importLibrary(db, readLibrary(copy.root));
    expect(errors()).toEqual([]);
    const { version } = await patent();
    await refused('PUT', 'patents/US90000001/claim-kinds', { version, kinds: [{ claimNo: 5, kind: 'independent' }] }, '请先重新抓取');
    await refused('POST', 'patents/US90000001/split', { version }, '请先重新抓取');
    const { kinds, missing } = await review();
    expect([kinds, missing.map((m) => [m.docId, m.reason])]).toEqual([[], expect.arrayContaining([['US90000001', '解析失败']])]);
  });
});

it('复查法律状态的任务没有做完时，还没拆解的照常列出', async () => {
  await db.insert(c.ingestJobs).values({ kind: 'status', request: 'FAM-DEMO', familyId: 'FAM-DEMO', state: 'failed', step: 'check' });
  expect((await review()).split.map((p) => p.docId)).toContain('EP90000003.1');
  await db.insert(c.ingestJobs).values({ kind: 'retry', request: 'FAM-DEMO', familyId: 'FAM-DEMO', state: 'failed', step: 'fetch' });
  expect((await review()).split).toEqual([]);
});

describe('重新抓取', () => {
  const hinge = { domain: 'demo-hinge', slots: ['pin_joint'] };
  it('没到自动重试的时间也立即再取；取到后不再列出', async () => {
    await useModels();
    site.broken.set('JP7000001B2', () => new Response('', { status: 500 }));
    await fetchNow(options(), 'US10000001B2', hinge);
    expect((await review()).missing).toMatchObject([{ docId: 'JP2019000001', awaiting: 'JP7000001B2', reason: '未取到原文', tried: '对方返回错误 500', job: null }]);
    await refused('POST', 'patents/JP2019000001/refetch', {}, '不运行任务', false);
    await db.update(c.dataSources).set({ state: 'disabled' });
    await refused('POST', 'patents/JP2019000001/refetch', {}, '没有启用的数据源');
    await db.update(c.dataSources).set({ state: 'enabled' });
    site.broken.clear();
    const asked = site.asked.length;
    await ok('POST', 'patents/JP2019000001/refetch');
    expect((await review()).missing[0]!.job).toEqual(expect.any(Number));
    await refused('POST', 'patents/JP2019000001/refetch', {}, '正在抓取');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(site.asked.length).toBeGreaterThan(asked);
    expect(record(`${DIR}/JP2019000001.yaml`).parse_state).toBe('elements_done');
    expect((await review()).missing).toEqual([]);
    await refused('POST', 'patents/JP2019000001/refetch', {}, '没有要取的文本');
    expect((await handled())[0]).toEqual(['refetch', 'JP2019000001', BY, TODAY]);
  });

  it('失败的重试任务可以重新开始', async () => {
    site.broken.set('JP7000001B2', () => new Response('', { status: 500 }));
    await fetchNow(options(), 'US10000001B2', hinge);
    await db.insert(c.ingestJobs).values({ kind: 'retry', request: FAM, familyId: FAM, state: 'failed', step: 'fetch', interruptions: 3 });
    await ok('POST', 'patents/JP2019000001/refetch');
    expect((await jobs()).find((j) => j.kind === 'retry')).toMatchObject({ state: 'queued', interruptions: 0 });
  });

  it('补取时，类型确认和核对跟着原文走：原文没变的保留，变了的失效并重新列出', async () => {
    await useModels();
    await fetchNow(options(), 'US10000001B2', hinge);
    const JP = `${DIR}/JP2019000001`;
    // 只缺说明书，重取时会重新解析
    const incomplete = async (change: (d: any) => void = () => {}) => {
      copy.edit(`${JP}.text.json`, (d) => { d.description_incomplete = true; change(d); });
      const hash = claimsHash(JSON.parse(text(`${JP}.text.json`)).claims);
      copy.edit(`${JP}.yaml`, (d) => { Object.assign(d, { confirmed_claim_kinds: [{ claim_no: 2, kind: 'dependent', hash, confirmed_by: BY, confirmed_on: TODAY }], reviewed_by: BY, reviewed_on: TODAY }); });
      await importLibrary(db, readLibrary(copy.root));
    };
    await incomplete();
    await ok('POST', 'patents/JP2019000001/refetch');
    await runNext(options());
    expect(JSON.parse(text(`${JP}.text.json`)).description_incomplete).toBeUndefined();
    expect(record(`${JP}.yaml`)).toMatchObject({ parse_state: 'elements_done', reviewed_by: BY, reviewed_on: TODAY, confirmed_claim_kinds: [{ claim_no: 2 }] });
    // 以前的原文与现在取到的不同
    await incomplete((d) => { Object.assign(d.claims[1], { text: '前記軸は中実である、請求項１に記載の蝶番。', hash: textHash('前記軸は中実である、請求項１に記載の蝶番。') }); });
    await ok('POST', 'patents/JP2019000001/refetch');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record(`${JP}.yaml`).confirmed_claim_kinds).toBeUndefined();
    expect(record(`${JP}.yaml`).reviewed_by).toBeUndefined();
    expect(errors()).toEqual([]);
  });
});

describe('选定部位', () => {
  const place = (slots: string[]) => ({ slots });
  it('抓取来的：只能选该品类的部位，选定后写入、发布并拆解', async () => {
    await useModels();
    model.slots = [];
    expect((await fetchNow(options(), 'US10000001B2', { domain: 'demo-hinge' })).state).toBe('needs_slots');
    expect((await review()).slots).toMatchObject([{ familyId: FAM, request: 'US10000001B2', reason: '整个家族都标不出部位', claim: { text: expect.any(String), language: 'zh' }, slots: [{ id: 'pin_joint', name: '销轴连接' }] }]);
    await refused('PUT', `unplaced/${FAM}/slots`, place(['no_slot']), '没有部位 no_slot');
    await refused('PUT', `unplaced/${FAM}/slots`, place([]), '请选择部位');
    const results = await Promise.all([1, 2].map(() => call('PUT', `unplaced/${FAM}/slots`, place(['pin_joint']))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await review()).slots).toEqual([]);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record(`${DIR}/US16000001.yaml`)).toMatchObject({ parse_state: 'elements_done', domain_slots: { 'demo-hinge': ['pin_joint'] } });
    expect((await patent('US16000001')).patent.reviewedBy).toBeNull();
    expect((await review()).handled).toMatchObject([{ action: 'slots', target: FAM, detail: '销轴连接' }]);
    await refused('PUT', `unplaced/${FAM}/slots`, place(['pin_joint']), '已经处理过');
  });

  it('上传来的：仍用上传的原件，不去网站上取', async () => {
    await useModels();
    model.slots = [];
    const html = site.page('US10000001B2', 'en')!;
    await uploadFile({ db, root: copy.root, runsJobs: true }, { domain: 'demo-hinge', kind: 'patent', fileName: 'US10000001B2.html', contentBase64: Buffer.from(html).toString('base64'), publication: 'US10000001B2', slots: [] });
    expect(await runNext(options())).toMatchObject({ state: 'needs_slots' });
    const [held] = (await review()).slots;
    const { jobId } = await ok('PUT', `unplaced/${held!.familyId}/slots`, place(['pin_joint']));
    const asked = site.asked.filter((a) => a.startsWith('US10000001B2')).length;
    expect(await runNext(options())).toMatchObject({ state: 'done', job: { id: jobId, kind: 'upload' } });
    expect(site.asked.filter((a) => a.startsWith('US10000001B2'))).toHaveLength(asked);
    expect((await db.select().from(c.uploadedFiles))[0]!.jobId).toBe(jobId);
    expect((await patent('US16000001')).patent.parseState).toBe('elements_done');
  });
});

describe('单条结论', () => {
  const draft: ConclusionDraft = { domain: 'demo-hinge', quote: { text: 'The pin is lubricated by an oil groove.', where: 'US9000001B2 说明书', language: 'en' }, record: { kind: 'mechanism', statement: '销轴须润滑', conditions: '虚构示例', credibility: '虚构示例', metric: 'groove_depth', value: 2, unit: '毫米', sources: ['US90000001#description'] } };
  const edit = { statement: '销轴须开油槽润滑', conditions: '虚构示例', metric: 'groove_depth', value: 2, unit: 'mm', sources: ['US90000001#description'] };
  const MANUAL = `${DOMAIN}/records/knowledge/manual.yaml`;
  it('修改：不合格的不保存；合格的写入并发布，仍标为未经核对，另一人再处理时被拒绝', async () => {
    const id = await holdConclusion(db, '单位不在允许的单位表内', draft);
    expect((await review()).conclusions).toMatchObject([{ id, title: '销轴须润滑', reason: '单位不在允许的单位表内', draft }]);
    await refused('PUT', `conclusions/${id}`, { ...edit, sources: ['US90000001#9'] }, '来源 US90000001#9 不存在');
    await refused('PUT', `conclusions/${id}`, { ...edit, unit: '毫米' }, '单位');
    await ok('PUT', `conclusions/${id}`, edit);
    const [written] = parse(text(MANUAL)).knowledge;
    expect(written).toMatchObject({ statement: '销轴须开油槽润滑', unit: 'mm', reviewed_by: null });
    const found = (await call<Api['knowledge']>('GET', 'knowledge?domain=demo-hinge')).body.find((k) => k.recordId === written.record_id)!;
    expect(found).toMatchObject({ statement: '销轴须开油槽润滑', reviewedBy: null, reviewedOn: null });
    expect(await handled()).toEqual([['edited', written.record_id, BY, TODAY]]);
    await refused('PUT', `conclusions/${id}`, edit, '已经处理过');
    await refused('POST', `conclusions/${id}/drop`, {}, '已经处理过');

    // 标为已核对，内容校验值不变
    await ok('PUT', `knowledge/${written.record_id}/review`, { version: found.contentHash });
    expect(parse(text(MANUAL)).knowledge[0]).toMatchObject({ reviewed_by: BY, reviewed_on: TODAY });
    expect((await call<Api['knowledge']>('GET', 'knowledge?domain=demo-hinge')).body.find((k) => k.recordId === written.record_id)).toMatchObject({ contentHash: found.contentHash, reviewedBy: BY, reviewedOn: TODAY });
    await setKnowledgeEnabled(db, written.record_id, false, { by: BY, on: TODAY });
    await refused('PUT', `knowledge/${written.record_id}/review`, { version: found.contentHash }, '已停用');
    await setKnowledgeEnabled(db, written.record_id, true, { by: BY, on: TODAY });
    copy.edit(MANUAL, (d) => { d.knowledge[0].statement = '又改过'; });
    await refused('PUT', `knowledge/${written.record_id}/review`, { version: found.contentHash }, '内容已经变了');
  });
  it('标为已核对只动核对人和日期，其余排版和注释不变', async () => {
    const file = `${DOMAIN}/records/knowledge/basics.yaml`;
    const before = text(file).replace('kind: "failure_mode"', 'kind: "mechanism"').replace('    symptom_tags: ["leaf_sagging"]\n', '').replace('    severity: null\n', '').replace(/ {4}required_measure: .*\n/, '').replace('statement: "销轴磨损后页板下垂"', 'statement: "销轴磨损后页板下垂"      # 对齐的注释');
    copy.write(file, before);
    await importLibrary(db, readLibrary(copy.root));
    const { contentHash } = (await call<Api['knowledge']>('GET', 'knowledge?domain=demo-hinge')).body.find((k) => k.recordId === 'DK-DEMO-002')!;
    await ok('PUT', 'knowledge/DK-DEMO-002/review', { version: contentHash });
    const at = before.lastIndexOf('reviewed_by: null');
    expect(text(file)).toBe(`${before.slice(0, at)}reviewed_by: "${BY}"\n    reviewed_on: "${TODAY}"${before.slice(at + 'reviewed_by: null'.length)}`);
  });
  it('不收录：不再列出，留下记录；专利不能这样处理', async () => {
    const id = await holdConclusion(db, '来源不完整', draft);
    await ok('POST', `conclusions/${id}/drop`);
    expect((await review()).conclusions).toEqual([]);
    expect(await handled()).toEqual([['dropped', null, BY, TODAY]]);
    expect((await call('POST', 'conclusions/999/drop')).status).toBe(404);
    expect((await call('POST', 'conclusions/US90000001/drop')).status).toBe(400);
    await expect(db.insert(c.reviewItems).values({ target: 'US90000001', title: 'x', action: 'dropped', handledBy: BY, handledOn: TODAY })).rejects.toThrow();
  });
  it.each(['DK-DEMO-001', 'DK-DEMO-002'])('%s 须由研发负责人审定，不能标为已核对', async (id) => {
    const { contentHash } = (await call<Api['knowledge']>('GET', 'knowledge?domain=demo-hinge')).body.find((k) => k.recordId === id)!;
    await refused('PUT', `knowledge/${id}/review`, { version: contentHash }, '须由研发负责人审定');
  });
});

it('待办列出候选用语，按品类归拢', async () => {
  copy.edit(`${DOMAIN}/domain_schema.yaml`, (d) => { d.structure_terms.push({ id: 'pin_cap', kind: '零件', name: '销帽', key: true, candidate: true }); });
  await importLibrary(db, readLibrary(copy.root));
  expect((await call<Api['todo']>('GET', 'todo')).body.terms).toEqual([{ domain: 'demo-hinge', names: ['销帽'] }]);
});
