import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, closeConclusion, collectionSchema as c, conclusionVersion, connect, type Db, hasPgroonga, holdConclusion, listChanges, migrateAll, reserveRecordId, schema, setKnowledgeEnabled, withFetchLock } from '@mech-design/server';
import { claimsHash, type ConclusionDraft, ConclusionEdit, MODEL_STEPS, textHash } from '@mech-design/shared';
import { checkLibrary, fetchNow, type JobOptions, patentHash, publishChanges, recordHistory, restoreRecord, reviewer, runNext, uploadFile } from '@mech-design/wiki-compiler';
import { signKnowledge } from '../signed.ts';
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
  await db.execute(sql`truncate review_items, uploaded_files, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, patent_pdfs, pending_fetches, unplaced_families, label_failures, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  copy = new Copy(db);
  site = new Site(sampleApps());
  model = new Model();
  await copy.save();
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
const handledRows = async (page = '') => (await call<Api['handled']>('GET', `review/handled${page && `?page=${page}`}`)).body;
const jobs = () => db.select().from(c.ingestJobs).orderBy(asc(c.ingestJobs.id));
const errors = () => checkLibrary(copy.library()).filter((i) => i.level === 'error').map((i) => i.message);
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
const handled = async () => (await handledRows()).rows.map((h) => [h.action, h.target, h.handledBy, h.handledOn]);
const BY = '测试账号';
/** 样例里本来就有两件从没拆过、也没有任务 */
const splits = async () => (await review()).split.filter((p) => !['DE209000000004', 'EP90000003.1'].includes(p.docId));

it('处理记录分页，新的在前', async () => {
  await db.insert(c.reviewItems).values(Array.from({ length: 21 }, (_, i) => ({ action: 'refetch' as const, title: `示例 ${i}`, target: 'US90000001', handledBy: BY, handledOn: TODAY })));
  const [first, second] = [await handledRows(), await handledRows('2')];
  expect([first.total, first.rows.length, first.rows[0]!.title]).toEqual([21, 20, '示例 20']);
  expect([second.page, second.rows.map((r) => r.title)]).toEqual([2, ['示例 0']]);
});

/** 以前标的核对人，现在不再新增 */
const signPatent = async () => {
  const { version } = await patent();
  copy.edit(US, (d) => { Object.assign(d, { reviewed_by: BY, reviewed_on: TODAY, reviewed_hash: version }); });
  await copy.save();
};
describe('退回重拆', () => {
  it('以前标的核对人：核对后改过内容的不算数，改回来或只改用语的照旧', async () => {
    await confirm('dependent');
    await signPatent();
    expect((await patent()).patent).toMatchObject({ reviewedBy: BY, reviewedOn: TODAY });
    const checked = text(US);
    copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '又改过'; });
    await copy.save();
    expect((await patent()).patent).toMatchObject({ reviewedBy: null, reviewedOn: null });
    copy.write(US, checked);
    copy.edit(US, (d) => { d.independent_claims[0].elements[1].structure_terms.pop(); });
    await copy.save();
    expect((await patent()).patent).toMatchObject({ reviewedBy: BY, reviewedOn: TODAY });
    expect(errors()).toEqual([]);
  });

  it('看到的不是现在的内容时不能退回；不能再标为已核对', async () => {
    const { version } = await patent();
    copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '改过的说明'; });
    await refused('POST', 'patents/US90000001/split', { version }, '内容已经变了');
    expect((await patent()).claims[0]!.elements![0]).toMatchObject({ feature: '改过的说明' });
    expect((await call('PUT', 'patents/US90000001/review', { version: (await patent()).version })).status).toBe(404);
  });

  it('退回后保留原来的技术特征但标明，以前的核对人不留；没有模型时停下说明，设置后重试拆成', async () => {
    await confirm('dependent');
    await signPatent();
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

  it('一直拆不成的保留原来的技术特征，列入待处理，不自动再拆；人再点才拆', async () => {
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

    // 要用回原来的，在修改历史里恢复
    const place = { db, root: copy.root };
    const failed = text(US);
    const by = { by: BY, on: TODAY };
    const { basis, versions } = (await recordHistory(place, 'patent', 'US90000001'))!;
    const rows = await db.select().from(schema.libraryHistory).where(eq(schema.libraryHistory.recordId, 'US90000001'));
    const good = versions.find((v) => rows.some((r) => r.id === v.id && (r.content as { parse_state?: string } | null)?.parse_state === 'elements_done'))!;
    expect(good.state).toBe('restorable');
    await restoreRecord(place, good.id, basis, by);
    await publishChanges(place, (await listChanges(db)).checksum, by);
    expect(record()).toMatchObject({ parse_state: 'elements_done', independent_claims: old });
    expect([record().elements_outdated, record().split_problem]).toEqual([undefined, undefined]);
    expect(await splits()).toEqual([]);
    copy.write(US, failed);
    await copy.save();

    model.wrong = undefined;
    await act('split');
    expect(record().split_problem).toBeUndefined();
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record()).toMatchObject({ parse_state: 'elements_done' });
  });

  it('重拆换下的候选用语，别处不再用到的从用语表删去；还在用的和别人写的都不动', async () => {
    await useModels();
    await confirm('dependent');
    const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
    const line = (id: string) => `  - {id: ${id}, kind: 零件, name: 名称${id}, key: true, candidate: true}\n`;
    const original = text(SCHEMA);
    const at = original.indexOf('structure_terms:\n') + 'structure_terms:\n'.length;
    copy.write(SCHEMA, original.slice(0, at) + ['only_here', 'shared', 'untouched'].map(line).join('') + original.slice(at));
    copy.edit(US, (d) => { d.independent_claims[0].elements[0].structure_terms.push('only_here', 'shared'); });
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms.push('shared'); });
    await copy.save();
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
    expect((await call('POST', 'patents/US1/split', { version })).status).toBe(404);
  });
});

it('保存失败时，记录、任务和处理记录都不变，如实说明；排除后再点就成功', async () => {
  const { version } = await patent();
  await failing(() => refused('POST', 'patents/US90000001/split', { version }, '没有处理成功，记录没有改动'));
  expect((await patent()).version).toBe(version);
  await act('split');
});

it('排队期间专利换了编号：不重复列出，任务照样只拆这一件', async () => {
  await useModels();
  const [OLD, NEW] = ['DE209000000004', 'DE209000000004U1'];
  await act('split', OLD);
  copy.edit(`${FAMILY}/${OLD}.yaml`, (d) => { d.doc_id = NEW; }).edit(`${FAMILY}/${OLD}.text.json`, (d) => { d.doc_id = NEW; }).edit(`${FAMILY}/family.yaml`, (d) => { d.members = d.members.map((m: string) => (m === OLD ? NEW : m)); });
  for (const end of ['.yaml', '.text.json']) renameSync(copy.path(`${FAMILY}/${OLD}${end}`), copy.path(`${FAMILY}/${NEW}${end}`));
  await copy.save();
  expect((await review()).split.map((p) => p.docId)).not.toContain(NEW);
  expect((await call('POST', `patents/${OLD}/split`, { version: '000000000000' })).status).toBe(404);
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
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3, 5]);
    const page = await patent();
    expect(page.claims.find((x) => x.claimNo === 5)).toMatchObject({ kind: 'independent', refersTo: [3], elements: [expect.anything()] });
    expect([text(US_TEXT), (await review()).kinds, errors()]).toEqual([original, [], []]);
    expect((await handledRows()).rows[0]).toMatchObject({ action: 'kinds', detail: '权利要求 5 独立' });
  });

  it('误选为从属后能改回独立并重拆；能撤销，撤销后回到待确认；程序自己判断出的不能改', async () => {
    await useModels();
    const shown = async () => (await patent()).claims.map((x) => [x.claimNo, x.kind, x.kindConfirmed]).filter(([no]) => no === 2 || no === 5);
    expect(await shown()).toEqual([[2, 'dependent', false], [5, 'to_confirm', false]]);
    await refused('PUT', 'patents/US90000001/claim-kinds', await kinds('to_confirm'), '类型没有改变');
    await confirm('dependent');
    await signPatent();
    expect(await shown()).toEqual([[2, 'dependent', false], [5, 'dependent', true]]);
    await refused('PUT', 'patents/US90000001/claim-kinds', await kinds('dependent'), '类型没有改变');
    await refused('PUT', 'patents/US90000001/claim-kinds', await kinds('to_confirm', 2), '权利要求 2 不用确认类型');

    await confirm('independent');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claim_numbers: [1, 3, 5], confirmed_claim_kinds: [{ claim_no: 5, kind: 'independent' }] });
    expect([record().reviewed_by, record().reviewed_hash]).toEqual([undefined, undefined]);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3, 5]);

    // 撤销：独立项少了一条，留下其余的技术特征并重拆
    await confirm('to_confirm');
    expect(record()).toMatchObject({ parse_state: 'not_split', elements_outdated: true, independent_claim_numbers: [1, 3], to_confirm_claim_numbers: [5] });
    expect(record().confirmed_claim_kinds).toBeUndefined();
    expect(record().independent_claims.map((x: any) => x.claim_no)).toEqual([1, 3]);
    expect(await shown()).toEqual([[2, 'dependent', false], [5, 'to_confirm', false]]);
    expect((await review()).kinds).toMatchObject([{ docId: 'US90000001', claims: [{ claimNo: 5 }] }]);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(record()).toMatchObject({ parse_state: 'elements_done' });
    expect((await handledRows()).rows.map((h) => h.detail)).toEqual(['权利要求 5 撤销确认', '权利要求 5 独立', '权利要求 5 从属']);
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

  it('唯一的独立权利要求撤销确认后，不留技术特征，也不排任务，回到待确认', async () => {
    await useModels();
    copy.edit(US_TEXT, (d) => { d.claims = d.claims.filter((x: any) => x.claim_no === 5).map((x: any) => ({ ...x, claim_no: 1, kind: 'to_confirm', refers_to: [], text: 'The leaves are steel.', hash: textHash('The leaves are steel.') })); });
    copy.edit(US, (d) => { Object.assign(d, { total_claims_count: 1, independent_claim_numbers: [], cross_reference_claim_numbers: [], to_confirm_claim_numbers: [1], independent_claims: [], parse_state: 'not_split' }); });
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { for (const k of d.knowledge) k.sources = ['US90000001#description']; });
    copy.edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { for (const k of d.knowledge) k.sources = ['US90000001#description']; });
    expect(errors()).toEqual([]);
    await copy.save();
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
    await copy.save();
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
    // 没有取到原文的不用人处理，写在专利页
    expect((await review()).missing).toEqual([]);
    expect((await call<Api['todo']>('GET', 'todo')).body.review.map((r) => r.key)).not.toContain('missing-JP2019000001');
    expect(await patent('JP2019000001')).toMatchObject({ patent: { parseState: 'not_fetched' }, fetching: { reason: '对方返回错误 500', retries: true, job: null } });
    await refused('POST', 'patents/JP2019000001/refetch', {}, '不运行任务', false);
    await db.update(c.dataSources).set({ state: 'disabled' });
    await refused('POST', 'patents/JP2019000001/refetch', {}, '没有启用的数据源');
    await db.update(c.dataSources).set({ state: 'enabled' });
    site.broken.clear();
    const asked = site.asked.length;
    await ok('POST', 'patents/JP2019000001/refetch');
    expect((await patent('JP2019000001')).fetching!.job).toEqual(expect.any(Number));
    await refused('POST', 'patents/JP2019000001/refetch', {}, '正在抓取');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(site.asked.length).toBeGreaterThan(asked);
    expect(record(`${DIR}/JP2019000001.yaml`).parse_state).toBe('elements_done');
    expect((await patent('JP2019000001')).fetching).toBeNull();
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
      const now = copy.library().families.flatMap((f) => f.patents).find((p) => p.record.doc_id === 'JP2019000001')!;
      copy.edit(`${JP}.yaml`, (d) => { d.reviewed_hash = patentHash(now); });
      await copy.save();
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
    expect((await handledRows()).rows).toMatchObject([{ action: 'slots', target: FAM, detail: '销轴连接' }]);
    await refused('PUT', `unplaced/${FAM}/slots`, place(['pin_joint']), '已经处理过');
  });

  it('上传来的：仍用上传的原件，不去网站上取', async () => {
    await useModels();
    model.slots = [];
    const html = site.page('US10000001B2', 'en')!;
    await uploadFile({ db, root: copy.root, runsJobs: true }, { domain: 'demo-hinge', kind: 'patent', fileName: 'US10000001B2.html', contentBase64: Buffer.from(html).toString('base64'), publication: 'US10000001B2', slots: [] }, { by: '测试账号', on: '2026-12-28' });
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
  it('修改：不合格的不保存；合格的写入并发布，另一人再处理时被拒绝', async () => {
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
  it('保存失败时如实说明，什么都不变，即使这一条已被别人处理', async () => {
    const id = await holdConclusion(db, '示例', draft);
    await failing(() => refusedEdit(id, '没有处理成功，记录没有改动'));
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
    await failing(async () => expect(reviewer({ db: raced, root: copy.root, runsJobs: true }).editConclusion(id, ConclusionEdit.parse(await seen(`conclusions/${id}`, edit)), { by: BY, on: TODAY })).rejects.toThrow('没有处理成功，记录没有改动'));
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
      ['核对', (id) => signKnowledge(copy, id, { by: BY, on: TODAY })],
      ['停用', (id) => setKnowledgeEnabled(db, id, false, { by: BY, on: TODAY })],
      ['更正', (id) => db.insert(c.recordChanges).values({ kind: 'correction', target: id, title: '示例', payload: { statement: '示例', hash: '000000000000', reports: [1] }, baseHash: '000000000000', proposedBy: BY, proposedOn: TODAY })],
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
    await failing(() => refusedEdit(first, '没有处理成功'));
    const { target } = await item(first);
    expect(target).toMatch(/^DK-MAN-/);
    await ok('PUT', `conclusions/${second}`, { ...edit, statement: '另一条' });
    expect((await item(second)).target).not.toBe(target);
    await reserveRecordId(db, first, (await item(second)).target!);
    copy.edit(MANUAL, (d) => { d.knowledge[0].credibility = '别的来路'; });
    await ok('PUT', `conclusions/${first}`, edit);
    expect(manual().map((k: any) => k.statement)).toEqual(['另一条', edit.statement]);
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
});

describe('按要做的事处理单条结论', () => {
  const BASIS = { credibility: '专利披露，无实测数据；由大模型提炼', conditions: '无' };
  const record = (statement: string, more: object = {}): ConclusionDraft['record'] => ({ kind: 'mechanism', statement, ...BASIS, sources: ['US90000001#description'], ...more });
  const manual = () => (existsSync(copy.path(`${DOMAIN}/records/knowledge/manual.yaml`)) ? parse(text(`${DOMAIN}/records/knowledge/manual.yaml`)).knowledge : []);
  const item = async (id: number) => (await review()).conclusions.find((x) => x.id === id)!;
  const hint = async (id: number) => (await review()).hints.conclusions[id]!;
  const editOf = (statement: string, more: object = {}) => ({ statement, conditions: '无', value: null, sources: ['US90000001#description'], ...more });
  const rows = () => db.select().from(c.extractedConclusions).orderBy(asc(c.extractedConclusions.id));
  /** 提炼出来、已经发布或等人处理的一条 */
  const extracted = async (statement: string, change: Partial<typeof c.extractedConclusions.$inferInsert>) => {
    await db.insert(c.knowledgeExtractions).values({ familyId: 'FAM-DEMO', docId: 'US90000001' }).onConflictDoNothing();
    await db.insert(c.extractedConclusions).values({ familyId: 'FAM-DEMO', batch: 0, record: record(statement), quotes: [], attempts: 1, basis: 'x', settled: true, ...change });
  };
  const publishOld = async (statement = '油槽润滑销轴') => {
    const id = await holdConclusion(db, '示例', { domain: 'demo-hinge', record: record(statement) });
    await ok('PUT', `conclusions/${id}`, editOf(statement));
    const recordId = manual().at(-1).record_id as string;
    await db.delete(c.reviewItems).where(eq(c.reviewItems.id, id));
    await extracted(statement, { recordId });
    return recordId;
  };

  it('分数写成小数，按改好的写法收录；权利要求按引用句式给出建议', async () => {
    const id = await holdConclusion(db, '结论里的“1/2 mm”写法不清（是分数），小数用小数点，不分节，乘方写成 10^5', { domain: 'demo-hinge', record: record('油槽深 1/2 mm') });
    expect(await hint(id)).toMatchObject({ task: 'writing', statement: '油槽深 0.5 mm', changes: [['1/2', '0.5']] });
    const { kinds, hints } = await review();
    expect(kinds.find((k) => k.docId === 'US90000001')!.claims).toEqual([{ claimNo: 5, text: 'The assembly of claim 3, wherein the leaves are steel.', cited: [{ claimNo: 3, text: expect.any(String) }] }]);
    // 说的不是同一个名称，没有把握
    expect(hints.kinds.US90000001).toEqual({});
  });

  it('没有写明部位的失效模式：选了部位按失效模式收录，须有对应措施；不针对部位的按机理收录', async () => {
    const hold = () => holdConclusion(db, '这是失效模式，却没有写明部位', { domain: 'demo-hinge', record: record('缺油时销轴磨损') });
    const id = await hold();
    expect((await hint(id)).task).toBe('slot');
    await refused('PUT', `conclusions/${id}`, editOf('缺油时销轴磨损', { slots: ['no_such'], requiredMeasure: '开油槽' }), '没有部位 no_such');
    await refused('PUT', `conclusions/${id}`, editOf('缺油时销轴磨损', { slots: ['pin_joint'] }), '失效模式必须写明');
    await ok('PUT', `conclusions/${id}`, editOf('缺油时销轴磨损', { slots: ['pin_joint'], requiredMeasure: '开油槽' }));
    expect(manual()).toMatchObject([{ kind: 'failure_mode', applies_to: { component_slots: ['pin_joint'] }, required_measure: '开油槽', severity: null }]);
    expect((await handledRows()).rows[0]).toMatchObject({ action: 'edited', detail: '销轴连接' });
    await ok('PUT', `conclusions/${await hold()}`, editOf('缺油时销轴磨损，与部位无关', { slots: [], requiredMeasure: '开油槽' }));
    expect(manual()[1]).toMatchObject({ kind: 'mechanism' });
    expect(manual()[1].required_measure).toBeUndefined();
    const other = await holdConclusion(db, '示例', { domain: 'demo-hinge', record: record('别的') });
    await refused('PUT', `conclusions/${other}`, editOf('别的', { slots: ['pin_joint'], requiredMeasure: '开油槽' }), '不用选部位');
  });

  it('没有写明部位、又有别的原因的也能选部位；没有选的按机理收录，不留对应措施', async () => {
    const hold = () => holdConclusion(db, '没有写明来源；这是失效模式，却没有写明部位', { domain: 'demo-hinge', record: record('缺油时销轴磨损', { required_measure: '开油槽' }) });
    const id = await hold();
    expect((await hint(id)).task).toBe('check');
    await ok('PUT', `conclusions/${id}`, editOf('缺油时销轴磨损', { requiredMeasure: '开油槽' }));
    await ok('PUT', `conclusions/${await hold()}`, editOf('缺油时销轴磨损，须处理', { slots: ['pin_joint'], requiredMeasure: '开油槽' }));
    expect(manual().map((k: { kind: string; required_measure?: string }) => [k.kind, k.required_measure])).toEqual([['mechanism', undefined], ['failure_mode', '开油槽']]);
  });
  it('结论里写的单位与所选的不一致时不收录', async () => {
    const id = await holdConclusion(db, '示例', { domain: 'demo-hinge', record: record('槽宽 3 cm') });
    await refused('PUT', `conclusions/${id}`, editOf('槽宽 3 cm', { metric: '槽宽', value: 3, unit: 'mm' }), '与单位 mm 不一致');
    await ok('PUT', `conclusions/${id}`, editOf('槽宽 3 cm', { metric: '槽宽', value: 3, unit: 'cm' }));
  });

  describe('与已发布的一条重复', () => {
    const REASON = '可能与另一条结论重复，出自同一处原文：油槽润滑销轴';
    const hold = async (reason = REASON) => {
      const id = await holdConclusion(db, reason, { domain: 'demo-hinge', record: record('油槽向销轴供油') });
      await extracted('油槽向销轴供油', { reviewItemId: id, reason });
      return id;
    };
    const into = async (id: number) => ({ into: { recordId: (await item(id)).twin!.recordId, hash: (await item(id)).twin!.hash } });

    it('换成新的：编号不变，来源留着；原来提炼的那一条记成不收录，不再更新这个编号', async () => {
      const old = await publishOld();
      const id = await hold();
      expect(await item(id)).toMatchObject({ twin: { recordId: old, statement: '油槽润滑销轴', requiredMeasure: null, metric: null, value: null, unit: null } });
      expect((await hint(id)).task).toBe('repeat');
      await ok('PUT', `conclusions/${id}`, editOf('油槽向销轴供油', await into(id)));
      expect(manual()).toMatchObject([{ record_id: old, statement: '油槽向销轴供油', sources: ['US90000001#description'] }]);
      expect((await rows()).map((r) => r.recordId)).toEqual([null, null]);
      expect((await handledRows()).rows.map((h) => [h.action, h.target, h.title]).sort()).toEqual([['dropped', null, '油槽润滑销轴'], ['edited', old, '油槽向销轴供油']]);
      expect(errors()).toEqual([]);
    });
    it('要换掉的那一条自己也在待处理里时，先处理那一条', async () => {
      const old = await publishOld();
      const id = await hold();
      await holdConclusion(db, '来源已变', { domain: 'demo-hinge', record: record('油槽润滑销轴'), replaces: old });
      await refused('PUT', `conclusions/${id}`, editOf('甲', await into(id)), '自己也在待处理里');
    });
    it('原来那一条出自别的家族的，改记成补充的出处，来源变了照样处理', async () => {
      const old = await publishOld();
      await db.insert(c.knowledgeExtractions).values({ familyId: 'FAM-OTHER' });
      const [was] = await rows();
      const id = await hold(`复核认为与 ${old} 意思相同，没有自动合并：油槽润滑销轴`);
      // 新提炼的这一条属于另一个家族
      await db.update(c.extractedConclusions).set({ familyId: 'FAM-OTHER' }).where(eq(c.extractedConclusions.reviewItemId, id));
      await copy.edit(`${DOMAIN}/records/knowledge/manual.yaml`, (d) => { Object.assign(d.knowledge[0], { source_quotes: [{ source: 'US90000001#description', text: 'The pin is lubricated by an oil groove.' }], source_basis: { texts: { 'US90000001#description': textHash('The pin is lubricated by an oil groove.') } } }); }).save();
      await ok('PUT', `conclusions/${id}`, editOf('油槽向销轴供油', await into(id)));
      const kept = (await rows()).find((r) => r.id === was!.id)!;
      expect(kept).toMatchObject({ recordId: old, sameAs: old, reviewItemId: null, writtenHash: expect.any(String), added: { sources: ['US90000001#description'], quotes: [{ source: 'US90000001#description' }] } });
      const [{ hash }] = (await db.select({ hash: schema.designKnowledge.contentHash }).from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, old))) as [{ hash: string }];
      expect(kept.writtenHash).toBe(hash);
    });
    it('都保留、保留已发布的，原来那一条都不动', async () => {
      const old = await publishOld();
      await ok('PUT', `conclusions/${await hold()}`, editOf('油槽向销轴供油'));
      expect(manual()).toMatchObject([{ record_id: old, statement: '油槽润滑销轴' }, { statement: '油槽向销轴供油' }]);
      await ok('POST', `conclusions/${await hold(`复核认为与 ${old} 意思相同，没有自动合并：油槽润滑销轴`)}/drop`);
      expect(manual()).toHaveLength(2);
    });
    it('那一条看过以后变了、有人动过、已停用，或与它无关的，都不换', async () => {
      const old = await publishOld();
      const id = await hold();
      const seenTwin = await into(id);
      await refused('PUT', `conclusions/${id}`, editOf('甲', { into: { recordId: 'DK-DEMO-001', hash: seenTwin.into.hash } }), '无关');
      await refused('PUT', `conclusions/${id}`, editOf('甲', { into: { recordId: old, hash: '000000000000' } }), '在这之后改过');
      await setKnowledgeEnabled(db, old, false, { by: BY, on: TODAY });
      await refused('PUT', `conclusions/${id}`, editOf('甲', seenTwin), '已停用');
      await setKnowledgeEnabled(db, old, true, { by: BY, on: TODAY });
      await signKnowledge(copy, old, { by: BY, on: TODAY });
      await refused('PUT', `conclusions/${id}`, editOf('甲', await into(id)), '有人核对过');
      expect(manual()).toMatchObject([{ statement: '油槽润滑销轴' }]);
      expect((await rows())[0]!.recordId).toBe(old);
    });
  });

  describe('各国说法不一致', () => {
    const KR = 'KR1020900000002#description';
    const held = async () => {
      const id = await holdConclusion(db, '与韩国的原文不一致', {
        domain: 'demo-hinge', quote: { text: 'The pin is lubricated by an oil groove.', where: '说明书', language: 'en' }, record: record('销轴由油槽润滑'),
        versions: { source: 'US90000001#description', others: [{ source: KR, country: 'KR', language: 'ko', result: 'different', quotes: ['상기 핀은 윤활 홈을 갖는다.'], problem: '韩国写的是销轴上有油槽', hash: textHash('상기 핀은 윤활 홈을 갖는다.') }] },
      });
      await extracted('销轴由油槽润滑', { reviewItemId: id, reason: '与韩国的原文不一致' });
      return id;
    };
    const wording = { countries: ['KR'], statement: '销轴上开有润滑槽', conditions: '无' };
    const answer = (value: object) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
    const written = (id: number, version: string) => reviewer({ db, root: copy.root, runsJobs: true, split: { secret: undefined, call: { fetch: model.fetch } } }).writeWordings(id, version);

    it('照另一国写好的结论存下来，不再重复问；草稿换了就不再用', async () => {
      await useModels();
      model.special = () => answer({ wordings: [wording] });
      const id = await held();
      const { version, wordings } = await item(id);
      expect([(await hint(id)).task, wordings]).toEqual(['versions', null]);
      expect(await Promise.all([written(id, version), written(id, version)])).toEqual([{ wordings: [wording] }, { wordings: [wording] }]);
      expect(model.asked).toHaveLength(1);
      expect(await item(id)).toMatchObject({ version, wordings: [wording] });
      // 写好以后再打开，用存下的
      expect(await written(id, version)).toEqual({ wordings: [wording] });
      expect(model.asked).toHaveLength(1);
      await expect(written(id, '000000000000')).rejects.toThrow('请刷新页面');
      expect(await written(999, version)).toBeNull();
      await db.update(c.reviewItems).set({ reason: '与韩国、日本的原文不一致' }).where(eq(c.reviewItems.id, id));
      expect((await item(id)).wordings).toBeNull();
    });
    it('没有设置模型时说明原因，不影响处理', async () => {
      const id = await held();
      const r = await call('POST', `conclusions/${id}/wordings`, { version: (await item(id)).version });
      expect([r.status, r.body.message]).toEqual([400, expect.stringContaining('大模型')]);
      await ok('PUT', `conclusions/${id}`, editOf('销轴上开有润滑槽', { sources: [KR] }));
      expect(manual()).toMatchObject([{ statement: '销轴上开有润滑槽', sources: [KR], source_quotes: [{ source: KR }] }]);
      expect((await handledRows()).rows[0]!.detail).toBe('以韩国的原文为准');
    });
    it('各写一条：两条一起写入，各有来历；有一条不合格就都不写', async () => {
      const id = await held();
      const also = { statement: '销轴上开有润滑槽', conditions: '依据韩国的原文', sources: [KR], value: null };
      await refused('PUT', `conclusions/${id}`, editOf('销轴由油槽润滑', { also: [{ ...also, statement: '润滑槽深 3 mm' }] }), '韩国的原文里没有 3 mm');
      await refused('PUT', `conclusions/${id}`, editOf('销轴由油槽润滑', { also: [{ ...also, sources: ['US90000001#9'] }] }), '来源 US90000001#9 不存在');
      expect(manual()).toEqual([]);
      await ok('PUT', `conclusions/${id}`, editOf('销轴由油槽润滑', { conditions: '依据美国的原文', also: [also] }));
      expect(manual().map((k: { statement: string; sources: string[] }) => [k.statement, k.sources])).toEqual([['销轴由油槽润滑', ['US90000001#description']], ['销轴上开有润滑槽', [KR]]]);
      const { rows: log } = await handledRows();
      expect(log.map((h) => [h.target, h.detail]).sort()).toEqual(manual().map((k: { record_id: string }, i: number) => [k.record_id, `以${['美国', '韩国'][i]}的原文为准`]));
      expect(new Set((await rows()).map((r) => r.reviewItemId)).size).toBe(2);
      const other = await holdConclusion(db, '示例', { domain: 'demo-hinge', record: record('别的') });
      await refused('PUT', `conclusions/${other}`, editOf('别的', { also: [also] }), '不能分开写');
    });
  });
});

it('候选用语用到时才处理，不列入待办', async () => {
  copy.edit(`${DOMAIN}/domain_schema.yaml`, (d) => { d.structure_terms.push({ id: 'pin_cap', kind: '零件', name: '销帽', key: true, candidate: true }); });
  await copy.save();
  expect(JSON.stringify((await call<Api['todo']>('GET', 'todo')).body)).not.toContain('销帽');
});
