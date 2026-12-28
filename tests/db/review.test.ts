import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, closeConclusion, collectionSchema as c, conclusionVersion, connect, type Db, hasPgroonga, holdConclusion, migrateAll, reserveRecordId, schema, setKnowledgeEnabled, withFetchLock } from '@mech-design/server';
import { claimsHash, type ConclusionDraft, ConclusionEdit, MODEL_STEPS, textHash } from '@mech-design/shared';
import { checkLibrary, fetchNow, importLibrary, type JobOptions, patentHash, readLibrary, reviewer, runNext, uploadFile } from '@mech-design/wiki-compiler';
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
  await db.execute(sql`truncate review_items, uploaded_files, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, pending_fetches, unplaced_families, label_failures, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  copy = new Copy();
  site = new Site(sampleApps());
  model = new Model();
  await importLibrary(db, readLibrary(copy.root));
});
afterEach(() => copy.disposeFresh());

async function useModels() {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values(MODEL_STEPS.map((step) => ({ step, modelId: row!.id })));
}
const options = (): JobOptions => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } } });
/** 单条结论没有另外写明时，按现在的内容处理 */
async function seen(path: string, payload: object): Promise<object> {
  const id = /^conclusions\/(\d+)/.exec(path)?.[1];
  if (!id || 'version' in payload) return payload;
  const [row] = await db.select().from(c.reviewItems).where(eq(c.reviewItems.id, Number(id)));
  return { ...payload, version: row ? conclusionVersion(row.reason!, row.draft!) : '000000000000' };
}
async function call<T = any>(method: 'GET' | 'POST' | 'PUT', path: string, given: object = {}, runsJobs = true): Promise<{ status: number; body: T }> {
  const { root } = copy;
  const payload = await seen(path, given);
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
/** 运行期间导入都会失败 */
const failing = async (run: () => Promise<unknown>) => {
  await db.execute(sql.raw(`create function fail_import() returns trigger language plpgsql as $$ begin raise exception '模拟导入失败'; end $$;
    create trigger fail_import before insert on domain_vocabularies execute function fail_import()`));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await run();
  } finally {
    quiet.mockRestore();
    await db.execute(sql.raw('drop trigger fail_import on domain_vocabularies; drop function fail_import()'));
  }
};
const refused = async (method: 'POST' | 'PUT', path: string, payload: object, message: string, runsJobs = true) => {
  const before = [text(US), text(US_TEXT), await db.select().from(c.reviewItems), await jobs()];
  const r = await call(method, path, payload, runsJobs);
  expect([r.status, r.body.message]).toEqual([400, expect.stringContaining(message)]);
  expect([text(US), text(US_TEXT), await db.select().from(c.reviewItems), await jobs()]).toEqual(before);
};
const act = async (action: string, id = 'US90000001') => ok(action === 'split' ? 'POST' : 'PUT', `patents/${id}/${action}`, { version: (await patent(id)).version });
const kinds = async (kind: string, claimNo = 5) => ({ version: (await patent()).version, kinds: [{ claimNo, kind }] });
const confirm = async (kind: string) => ok('PUT', 'patents/US90000001/claim-kinds', await kinds(kind));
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
    expect(record()).toMatchObject({ reviewed_by: BY, reviewed_on: TODAY, reviewed_hash: (await patent()).version });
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
    // 核对后直接改了文件：不再算核对过；改回来的照旧
    const checked = text(US);
    copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '又改过'; });
    await importLibrary(db, readLibrary(copy.root));
    expect((await patent()).patent).toMatchObject({ reviewedBy: null, reviewedOn: null });
    copy.write(US, checked);
    copy.edit(US, (d) => { d.independent_claims[0].elements[1].structure_terms.pop(); });
    await importLibrary(db, readLibrary(copy.root));
    expect((await patent()).patent).toMatchObject({ reviewedBy: BY, reviewedOn: TODAY });
    copy.edit(US, (d) => { delete d.reviewed_hash; });
    await importLibrary(db, readLibrary(copy.root));
    expect((await patent()).patent).toMatchObject({ reviewedBy: null, reviewedOn: null });
  });

  it('退回后保留原来的要件但标明，不算已核对；没有模型时停下说明，设置后重试拆成', async () => {
    await confirm('dependent');
    await act('review');
    const old = record().independent_claims;
    const original = text(US_TEXT);
    await act('split');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claims: old });
    expect([record().reviewed_by, record().reviewed_hash]).toEqual([undefined, undefined]);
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

  it('重拆换下的候选用语，别处不再用到的从用语表删去；还在用的、别人写的和注释都不动', async () => {
    await useModels();
    await confirm('dependent');
    const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
    const line = (id: string) => `  - {id: ${id}, kind: 零件, name: 名称${id}, key: true, candidate: true}   # ${id} 的注释\n`;
    const original = text(SCHEMA);
    const at = original.indexOf('structure_terms:\n') + 'structure_terms:\n'.length;
    copy.write(SCHEMA, original.slice(0, at) + ['only_here', 'shared', 'untouched'].map(line).join('') + original.slice(at));
    copy.edit(US, (d) => { d.independent_claims[0].elements[0].structure_terms.push('only_here', 'shared'); });
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms.push('shared'); });
    await importLibrary(db, readLibrary(copy.root));
    const ids = () => parse(text(SCHEMA)).structure_terms.map((t: any) => t.id);
    const before = ids();
    // 没有拆成的不删
    model.wrong = '【权利要求 1】';
    await act('split');
    await runNext(options());
    expect(record().split_problem).toEqual(expect.any(String));
    expect(ids()).toEqual(before);
    model.wrong = undefined;
    await act('split');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(ids()).toEqual([...before.filter((id: string) => id !== 'only_here'), 'cup']);
    expect(text(SCHEMA)).toContain('# shared 的注释');
    expect(text(SCHEMA)).toContain('# untouched 的注释');
    expect(errors()).toEqual([]);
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
  await failing(() => refused('POST', 'patents/US90000001/split', { version }, '没有发布成功，记录已还原'));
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

  it('误选为从属后能改回独立并重拆；能撤销，撤销后回到待确认；程序自己判断出的不能改', async () => {
    await useModels();
    const shown = async () => (await patent()).claims.map((x) => [x.claimNo, x.kind, x.kindConfirmed]).filter(([no]) => no === 2 || no === 5);
    expect(await shown()).toEqual([[2, 'dependent', false], [5, 'to_confirm', false]]);
    await refused('PUT', 'patents/US90000001/claim-kinds', await kinds('to_confirm'), '类型没有改变');
    await confirm('dependent');
    await act('review');
    expect(await shown()).toEqual([[2, 'dependent', false], [5, 'dependent', true]]);
    await refused('PUT', 'patents/US90000001/claim-kinds', await kinds('dependent'), '类型没有改变');
    await refused('PUT', 'patents/US90000001/claim-kinds', await kinds('to_confirm', 2), '权利要求 2 不用确认类型');

    await confirm('independent');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claim_numbers: [1, 3, 5], confirmed_claim_kinds: [{ claim_no: 5, kind: 'independent' }] });
    expect([record().reviewed_by, record().reviewed_hash]).toEqual([undefined, undefined]);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3, 5]);

    // 撤销：独立项少了一条，留下其余的要件并重拆
    await confirm('to_confirm');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claim_numbers: [1, 3], to_confirm_claim_numbers: [5] });
    expect(record().confirmed_claim_kinds).toBeUndefined();
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3]);
    expect(await shown()).toEqual([[2, 'dependent', false], [5, 'to_confirm', false]]);
    expect((await review()).kinds).toMatchObject([{ docId: 'US90000001', claims: [{ claimNo: 5 }] }]);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record()).toMatchObject({ parse_state: 'elements_done' });
    expect((await review()).handled.map((h) => h.detail)).toEqual(['权利要求 5 撤销确认', '权利要求 5 独立', null, '权利要求 5 从属']);
    expect(errors()).toEqual([]);
  });

  it('误选为已删除的仍列在专利页，能改回独立并重拆，总数跟着恢复', async () => {
    await useModels();
    const total = record().total_claims_count;
    await confirm('deleted');
    expect([record().total_claims_count, record().parse_state]).toEqual([total - 1, 'elements_done']);
    expect((await patent()).claims.find((x) => x.claimNo === 5)).toMatchObject({ kind: 'deleted', kindConfirmed: true, text: expect.stringContaining('The assembly') });
    await confirm('independent');
    expect(record()).toMatchObject({ total_claims_count: total, parse_state: 'not_split', independent_claim_numbers: [1, 3, 5] });
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3, 5]);
    expect(errors()).toEqual([]);
  });

  it('唯一的独立权利要求撤销确认后，不留要件，也不排任务，回到待确认', async () => {
    await useModels();
    copy.edit(US_TEXT, (d) => { d.claims = d.claims.filter((x: any) => x.claim_no === 5).map((x: any) => ({ ...x, claim_no: 1, kind: 'to_confirm', refers_to: [], text: 'The leaves are steel.', hash: textHash('The leaves are steel.') })); });
    copy.edit(US, (d) => { Object.assign(d, { total_claims_count: 1, independent_claim_numbers: [], cross_reference_claim_numbers: [], to_confirm_claim_numbers: [1], independent_claims: [], parse_state: 'not_split' }); });
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { for (const k of d.knowledge) k.sources = ['US90000001#description']; });
    copy.edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { for (const k of d.knowledge) k.sources = ['US90000001#description']; });
    expect(errors()).toEqual([]);
    await importLibrary(db, readLibrary(copy.root));
    await ok('PUT', 'patents/US90000001/claim-kinds', await kinds('independent', 1));
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record()).toMatchObject({ parse_state: 'elements_done', same_model_review: true });
    const { length } = await jobs();
    await ok('PUT', 'patents/US90000001/claim-kinds', await kinds('to_confirm', 1));
    expect(record()).toMatchObject({ parse_state: 'not_split', independent_claims: [], to_confirm_claim_numbers: [1] });
    expect([record().elements_outdated, record().same_model_review]).toEqual([undefined, undefined]);
    expect([errors(), (await jobs()).length]).toEqual([[], length]);
    expect((await review()).kinds).toMatchObject([{ docId: 'US90000001' }]);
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
      const now = readLibrary(copy.root).families.flatMap((f) => f.patents).find((p) => p.record.doc_id === 'JP2019000001')!;
      copy.edit(`${JP}.yaml`, (d) => { d.reviewed_hash = patentHash(now); });
      await importLibrary(db, readLibrary(copy.root));
    };
    await incomplete();
    await ok('POST', 'patents/JP2019000001/refetch');
    await runNext(options());
    expect(JSON.parse(text(`${JP}.text.json`)).description_incomplete).toBeUndefined();
    expect(record(`${JP}.yaml`)).toMatchObject({ parse_state: 'elements_done', reviewed_by: BY, reviewed_on: TODAY, confirmed_claim_kinds: [{ claim_no: 2 }] });
    expect((await patent('JP2019000001')).patent).toMatchObject({ reviewedBy: BY, reviewedOn: TODAY });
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
  it('补上硬度标度的，指标名称也带上标度，两种标度都能收录', async () => {
    for (const [value, unit] of [[58, 'HRC'], [900, 'HV']] as const) {
      const id = await holdConclusion(db, '有数值没有单位', draft);
      await ok('PUT', `conclusions/${id}`, { ...edit, statement: `销轴表面硬度为 ${value} ${unit}`, metric: '表面硬度', value, unit });
    }
    expect(parse(text(MANUAL)).knowledge.map((k: { metric: string }) => k.metric)).toEqual(['表面硬度（HRC）', '表面硬度（HV）']);
  });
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
    expect(parse(text(MANUAL)).knowledge[0].reviewed_hash).toBe(found.contentHash);
    copy.edit(MANUAL, (d) => { d.knowledge[0].statement = '又改过'; });
    await refused('PUT', `knowledge/${written.record_id}/review`, { version: found.contentHash }, '内容已经变了');
    // 直接改了文件，不再算核对过
    expect((await known()).find((k) => k.recordId === written.record_id)).toMatchObject({ statement: '又改过', reviewedBy: null, reviewedOn: null });
  });
  const known = async () => (await call<Api['knowledge']>('GET', 'knowledge?domain=demo-hinge')).body;
  const manual = () => (existsSync(copy.path(MANUAL)) ? parse(text(MANUAL)).knowledge : []);
  const item = async (id: number) => (await db.select().from(c.reviewItems).where(eq(c.reviewItems.id, id)))[0]!;

  it('结论与数值不一致的不保存，指出是哪个数；失效模式的严重度一律留空', async () => {
    const id = await holdConclusion(db, '示例', { domain: 'demo-hinge', record: { ...draft.record, kind: 'failure_mode', applies_to: { component_slots: ['pin_joint'], architectures: [] } } });
    await refused('PUT', `conclusions/${id}`, { ...edit, statement: '油槽深 3 mm', requiredMeasure: '开油槽' }, '结论里写的是 3 mm，与数值 2 mm 不一致');
    await refused('PUT', `conclusions/${id}`, edit, '失效模式必须写明');
    await ok('PUT', `conclusions/${id}`, { ...edit, statement: '油槽深 2 毫米，销径 8 mm', requiredMeasure: '开油槽' });
    expect(manual()).toMatchObject([{ kind: 'failure_mode', severity: null, required_measure: '开油槽', value: 2 }]);
  });
  it('页面上看到的不是现在的草稿时，修改和不收录都拒绝；不带校验值的也拒绝', async () => {
    const id = await holdConclusion(db, '示例', draft);
    const [{ version } = { version: '' }] = (await review()).conclusions;
    await db.update(c.reviewItems).set({ draft: { ...draft, record: { ...draft.record, statement: '换成了新的草稿' } } }).where(eq(c.reviewItems.id, id));
    await refused('PUT', `conclusions/${id}`, { ...edit, version }, '请刷新页面');
    await refused('POST', `conclusions/${id}/drop`, { version }, '请刷新页面');
    await refused('PUT', `conclusions/${id}`, { ...edit, version: undefined }, '缺少内容校验值');
    await refused('POST', `conclusions/${id}/drop`, { version: undefined }, '缺少内容校验值');
    await ok('POST', `conclusions/${id}/drop`, { version: (await review()).conclusions[0]!.version });
  });
  it('发布失败时如实说明并还原文件，即使这一条已被别人处理', async () => {
    const id = await holdConclusion(db, '示例', draft);
    await failing(() => refusedEdit(id, '没有发布成功，记录已还原'));
    expect([existsSync(copy.path(MANUAL)), (await item(id)).action]).toEqual([false, null]);
    // 回滚后、查有没有提交以前，被另一人标为不收录：不能因为“处理过”就当成自己保存成功
    const raced = new Proxy(db, { get: (target, key) => (key !== 'transaction' ? Reflect.get(target, key) : async (...args: Parameters<Db['transaction']>) => {
      try {
        return await target.transaction(...args);
      } catch (e) {
        await closeConclusion(target, id, { action: 'dropped', target: null }, { by: '另一人', on: TODAY });
        throw e;
      }
    }) });
    await failing(async () => expect(reviewer({ db: raced, root: copy.root, runsJobs: true }).editConclusion(id, ConclusionEdit.parse(await seen(`conclusions/${id}`, edit)), { by: BY, on: TODAY })).rejects.toThrow('没有发布成功，记录已还原'));
    expect([existsSync(copy.path(MANUAL)), (await item(id)).action]).toEqual([false, 'dropped']);
  });
  const refusedEdit = async (id: number, message: string) => {
    const r = await call('PUT', `conclusions/${id}`, edit);
    expect([r.status, r.body.message]).toEqual([400, expect.stringContaining(message)]);
  };
  it('修改与不收录同时进行，只有一个生效，文件与处理记录一致', async () => {
    const id = await holdConclusion(db, '示例', draft);
    const results = await Promise.all([call('PUT', `conclusions/${id}`, edit), call('POST', `conclusions/${id}/drop`)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const { action, target } = await item(id);
    expect([action, target]).toEqual(manual().length ? ['edited', manual()[0].record_id] : ['dropped', null]);
    // 任务占着时，不收录也要等
    const other = await holdConclusion(db, '示例', draft);
    await withFetchLock(db, () => refused('POST', `conclusions/${other}/drop`, {}, '正在'));
  });
  /** 文件写好、还没提交时进程中断，重启后照文件发布 */
  const interrupted = async () => {
    const id = await holdConclusion(db, '示例', draft);
    await ok('PUT', `conclusions/${id}`, edit);
    const { target } = await item(id);
    await db.update(c.reviewItems).set({ action: null, handledBy: null, handledOn: null }).where(eq(c.reviewItems.id, id));
    return { id, recordId: target! };
  };
  it('写好文件后中断的：再修改时更新那一条，不重复', async () => {
    const { id, recordId } = await interrupted();
    expect((await review()).conclusions).toMatchObject([{ id }]);
    await ok('PUT', `conclusions/${id}`, { ...edit, conditions: '改过的条件' });
    expect(manual()).toMatchObject([{ record_id: recordId, conditions: '改过的条件' }]);
    expect((await known()).filter((k) => k.recordId.startsWith('DK-MAN'))).toMatchObject([{ recordId, conditions: '改过的条件' }]);
    expect(await item(id)).toMatchObject({ action: 'edited', target: recordId });
  });
  it('写好文件后中断的，之后又有人核对、停用或更正过：不再盖掉；不收录时记录留着，如实记成已经收录', async () => {
    const touch: [string, (recordId: string) => Promise<unknown>][] = [
      ['核对', async (id) => ok('PUT', `knowledge/${id}/review`, { version: (await known()).find((k) => k.recordId === id)!.contentHash })],
      ['停用', (id) => setKnowledgeEnabled(db, id, false, { by: BY, on: TODAY })],
      ['更正或审定', (id) => db.insert(c.recordChanges).values({ kind: 'correction', target: id, title: '示例', payload: { statement: '示例', hash: '000000000000', reports: [1] }, baseHash: '000000000000', proposedBy: BY, proposedOn: TODAY })],
    ];
    for (const [why, act] of touch) {
      const { id, recordId } = await interrupted();
      await act(recordId);
      const before = text(MANUAL);
      await refused('PUT', `conclusions/${id}`, { ...edit, conditions: '改过的条件' }, `${recordId} 已经收录，之后又有人${why}过`);
      await ok('POST', `conclusions/${id}/drop`);
      expect([text(MANUAL), await item(id)]).toMatchObject([before, { action: 'edited', target: recordId }]);
    }
    await db.delete(c.recordChanges);
    await db.delete(schema.domainOverrides);
  });
  it('写好文件后中断的：不收录时一并移除，别的记录不动', async () => {
    const { id, recordId } = await interrupted();
    const other = await holdConclusion(db, '示例', draft);
    await ok('PUT', `conclusions/${other}`, { ...edit, statement: '另一条' });
    await ok('POST', `conclusions/${id}/drop`);
    expect(manual()).toMatchObject([{ statement: '另一条' }]);
    expect((await known()).map((k) => k.recordId)).not.toContain(recordId);
    expect(await item(id)).toMatchObject({ action: 'dropped', target: null });
    // 只剩这一条时，文件一起删去
    await db.update(c.reviewItems).set({ action: null, handledBy: null, handledOn: null }).where(eq(c.reviewItems.id, other));
    await ok('POST', `conclusions/${other}/drop`);
    expect([existsSync(copy.path(MANUAL)), errors()]).toEqual([false, []]);
  });
  it('写文件以前先存下编号；预定的编号别的记录不占用，被直接写进文件的另一条占用时另取编号', async () => {
    const [first, second] = [await holdConclusion(db, '示例', draft), await holdConclusion(db, '示例', draft)];
    await failing(() => refusedEdit(first, '没有发布成功'));
    const { target } = await item(first);
    expect(target).toMatch(/^DK-MAN-/);
    await ok('PUT', `conclusions/${second}`, { ...edit, statement: '另一条' });
    expect((await item(second)).target).not.toBe(target);
    await reserveRecordId(db, first, (await item(second)).target!);
    copy.edit(MANUAL, (d) => { d.knowledge[0].credibility = '别的来路'; });
    await ok('PUT', `conclusions/${first}`, edit);
    expect(manual().map((k: any) => k.statement)).toEqual(['另一条', edit.statement]);
  });
  it('标为已核对只动核对的那几行，其余排版和注释不变', async () => {
    const file = `${DOMAIN}/records/knowledge/basics.yaml`;
    const before = text(file).replace('kind: "failure_mode"', 'kind: "mechanism"').replace('    symptom_tags: ["leaf_sagging"]\n', '').replace('    severity: null\n', '').replace(/ {4}required_measure: .*\n/, '').replace('statement: "销轴磨损后页板下垂"', 'statement: "销轴磨损后页板下垂"      # 对齐的注释');
    copy.write(file, before);
    await importLibrary(db, readLibrary(copy.root));
    const { contentHash } = (await call<Api['knowledge']>('GET', 'knowledge?domain=demo-hinge')).body.find((k) => k.recordId === 'DK-DEMO-002')!;
    await ok('PUT', 'knowledge/DK-DEMO-002/review', { version: contentHash });
    const at = before.lastIndexOf('reviewed_by: null');
    expect(text(file)).toBe(`${before.slice(0, at)}reviewed_by: "${BY}"\n    reviewed_on: "${TODAY}"\n    reviewed_hash: "${contentHash}"${before.slice(at + 'reviewed_by: null'.length)}`);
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
