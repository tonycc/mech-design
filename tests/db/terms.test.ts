import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { parse } from 'yaml';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, migrateAll, withFetchLock } from '@mech-design/server';
import { MODEL_STEPS, type StructureTerm } from '@mech-design/shared';
import { aroundRecord, checkLibrary, differencesOf, dropUnusedTerms, type JobOptions, loadLibrary, patentHash, publishChanges, runBackground, runNext, splitTerm } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN, FAMILY, REPO } from '../library.ts';
import { signedIn } from '../login.ts';
import { Model } from '../model.ts';
import { oldTermChange } from '../old-term.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
const search = await hasPgroonga(admin.db);
const US = `${FAMILY}/US90000001.yaml`;
const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const KR = `${FAMILY}/KR1020900000002.yaml`;
const STRUCTURES = `${DOMAIN}/records/knowledge/structures.yaml`;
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

/** 美国一件叫“圆锥销尖”，韩国一件叫“锥形销尖”，都由模型取名 */
const TIP = { id: 'conical_pin_tip', kind: '零件', name: '圆锥销尖', key: true, candidate: true };
const CONE = { id: 'pin_cone', kind: '零件', name: '锥形销尖', key: true, candidate: true };
let model: Model;
const data = (file: string) => parse(readFileSync(copy.path(file), 'utf8'));
const element = (d: any, n = 0) => d.independent_claims[0].elements[n];

beforeEach(async () => {
  await db.execute(sql`truncate record_changes, releases, ingest_jobs, job_logs, background_problems, term_verdicts, scanned_terms, model_settings, model_steps restart identity cascade`);
  copy = new Copy(db);
  copy.edit(SCHEMA, (d) => { d.structure_terms.push(TIP, CONE); }).edit(US, (d) => { element(d, 1).structure_terms = ['pin_joins_leaves', 'conical_pin_tip']; }).edit(KR, (d) => { element(d).structure_terms.push('pin_cone'); });
  await copy.save();
  model = new Model();
  model.special = answering();
  const { root } = copy;
  const refuse = () => Promise.reject(new Error('不应调用'));
  app = signedIn(buildApp({ db, collection: true, splitTerm: (id, split, handler) => splitTerm({ db, root }, id, split, handler), publisher: { publish: (checksum, handler) => publishChanges({ db, root }, checksum, handler), withdraw: refuse, registerCoverage: refuse, registerCheck: refuse } }), db);
});
afterEach(async () => {
  await app.close();
  copy.dispose();
});

const reply = (answer: object) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] });
/** 找疑似时把所有名称算一组；复核时按 judge 回答，默认各个销尖相同，它看得到这一对的全文 */
const answering = (judge: (pair: string) => string = (pair) => (pair.includes('“两片页板”') ? 'different' : 'same')) => (step: string, prompt: string) => {
  if (step === 'part_merge') return reply({ groups: [[...prompt.matchAll(/^N\d+/gm)].map((m) => m[0])] });
  if (step === 'part_review') return reply({ pairs: prompt.split(/^第 /m).slice(1).map((pair, i) => ({ id: i + 1, verdict: judge(pair), reason: '示例' })) });
  return undefined;
};
async function useModels() {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values(MODEL_STEPS.map((step) => ({ step, modelId: row!.id })));
}
const options = (): JobOptions => ({ db, root: copy.root, split: { secret: undefined, call: { fetch: model.fetch } }, waitMs: 0 });
const jobs = () => db.select({ kind: c.ingestJobs.kind, request: c.ingestJobs.request, state: c.ingestJobs.state }).from(c.ingestJobs).orderBy(c.ingestJobs.id);
/** 后台检查一次，排上的都做完 */
async function runMerge() {
  await runBackground(options(), 'terms');
  const results = [];
  for (let r = await runNext(options()); r; r = await runNext(options())) results.push({ kind: r.job.kind, state: r.state, problem: r.problem });
  return results;
}
const MERGED = [{ kind: 'merge', state: 'done', problem: undefined }];
const sameAs = () => Object.fromEntries((data(SCHEMA).structure_terms as StructureTerm[]).filter((t) => t.same_as).map((t) => [t.id, t.same_as]));
const get = async <K extends keyof Api>(_kind: K, path: string, query: Record<string, string> = {}): Promise<Api[K]> => {
  const r = await app.inject({ url: `/api/${path}`, query });
  expect([r.statusCode, r.json().message]).toEqual([200, undefined]);
  return r.json();
};
const send = async (method: 'PUT' | 'POST', path: string, payload: object) => {
  const r = await app.inject({ method, url: `/api/${path}`, payload });
  return { status: r.statusCode, message: r.json().message as string | undefined };
};
const split = (id: string, ...list: string[]) => send('PUT', `terms/${id}/split`, { names: list });
const publish = async () => send('POST', 'changes/publish', { checksum: (await get('changes', 'changes')).checksum });
const shown = async (docId: string) => (await get('patent', `patents/${docId}`)).claims.flatMap((x) => x.elements ?? []).flatMap((e) => e.terms);
/** ST-DEMO-003 与美国一件的比对 */
const compared = async () => (await get('slot', 'slot', { domain: 'demo-hinge', slot: 'pin_joint', countries: 'US' })).risks!.structures.find((x) => x.structure.recordId === 'ST-DEMO-003')!.results.find((r) => r.docId === 'US90000001')!.comparison!;
const own = async () => (await get('terms', 'terms')).filter((t) => t.domainId === 'demo-hinge').map((t) => [t.name, t.names, t.patents.map((p) => p.docId)]);

it('自动归并：页面都用标准名称，专利记录和核对用的校验值不变', async () => {
  await useModels();
  const before = [data(US), data(KR)];
  const hashes = async () => (await loadLibrary({ db, root: copy.root })).families[0]!.patents.map((p) => patentHash(p));
  const was = await hashes();
  expect(await own()).toEqual([['两片页板', ['两片合页板'], ['KR1020900000002', 'US90000001']]]);
  expect(await runMerge()).toEqual(MERGED);
  expect(sameAs()).toEqual({ pin_cone: 'conical_pin_tip' });
  expect([data(US), data(KR)]).toEqual(before);
  expect(await hashes()).toEqual(was);
  expect(await own()).toContainEqual(['圆锥销尖', ['锥形销尖'], ['KR1020900000002', 'US90000001']]);
  expect([await shown('KR1020900000002'), await shown('US90000001')]).toEqual([expect.arrayContaining(['圆锥销尖']), expect.arrayContaining(['圆锥销尖'])]);
  const family = (await get('patents', 'patents', { domain: 'demo-hinge', slot: 'pin_joint', countries: 'US' })).families.find((f) => f.familyId === 'FAM-DEMO')!;
  expect(family.terms).toEqual(['两片页板', '销轴连接页板', '销轴压入一片页板', '圆锥销尖']);
  // 归并不算确认
  expect((await compared()).verdict).toBe('depends');
  // 找过的不再找
  model.asked = [];
  expect(await runMerge()).toEqual([]);
  expect(model.asked).toEqual([]);
});

it.runIf(search)('归并后，用其他名称能查到写着标准名称的专利', async () => {
  await useModels();
  await runMerge();
  const found = await get('search', 'search', { q: '锥形销尖' });
  expect(found.families.map((f) => f.familyId)).toEqual(['FAM-DEMO']);
  expect(found.terms.map((t) => t.name)).toEqual(['圆锥销尖']);
});

it('拆开：发布后各用各的名称，有了新名称再归并时也不并回', async () => {
  await useModels();
  await runMerge();
  expect(await split('conical_pin_tip', '锥形销尖')).toEqual({ status: 200, message: undefined });
  expect((await get('terms', 'terms')).find((t) => t.id === 'conical_pin_tip')).toMatchObject({ splitting: true, names: ['锥形销尖'] });
  expect((await split('conical_pin_tip', '锥形销尖')).message).toContain('已经处理过');
  expect(await publish()).toEqual({ status: 200, message: undefined });
  expect(sameAs()).toEqual({});
  expect(data(SCHEMA).structure_terms.slice(-2)).toMatchObject([{ id: 'conical_pin_tip', apart: ['锥形销尖'] }, { id: 'pin_cone', apart: ['圆锥销尖'] }]);
  expect(await shown('KR1020900000002')).toContain('锥形销尖');
  expect(await own()).toHaveLength(1);
  expect(await runMerge()).toEqual([]);
  copy.edit(SCHEMA, (d) => { d.structure_terms.push({ ...TIP, id: 'pin_point', name: '销的尖端' }); }).edit(KR, (d) => { element(d).structure_terms.push('pin_point'); });
  await copy.save();
  expect(await runMerge()).toEqual(MERGED);
  // 新名称与两边都判为相同，只能归到一边
  expect(Object.keys(sameAs())).toHaveLength(1);
  expect(sameAs()).not.toHaveProperty('pin_cone', 'conical_pin_tip');
});

it('人写的同义叫法也能拆开；名称不在下面、没有选名称的不保存', async () => {
  expect((await split('two_leaves', '两片合页板')).status).toBe(200);
  await publish();
  expect(data(SCHEMA).structure_terms[0]).toMatchObject({ id: 'two_leaves', apart: ['两片合页板'] });
  expect(data(SCHEMA).structure_terms[0].synonyms ?? []).toEqual([]);
  expect((await split('two_leaves', '两片合页板')).message).toContain('已经不在“两片页板”下面');
  expect((await split('two_leaves')).message).toContain('请选择名称');
  expect((await split('no_such', '甲')).message).toContain('已经变了');
  expect((await get('changes', 'changes')).changes).toEqual([]);
});

it('两次判断不一致、判为不同的都不归并', async () => {
  await useModels();
  let n = 0;
  model.special = answering(() => (n++ ? 'different' : 'same'));
  expect(await runMerge()).toEqual(MERGED);
  expect(sameAs()).toEqual({});
  expect(await db.select().from(c.termVerdicts)).toEqual(expect.arrayContaining([expect.objectContaining({ verdict: 'unsure' })]));
});

it('同一对判断两次，先后相反；同一家族的不写“不同家族”', async () => {
  await useModels();
  await runMerge();
  const prompts = model.asked.filter((x) => x.step === 'part_review' && x.prompt.startsWith('第 ')).map((x) => x.prompt);
  const pairs = prompts.flatMap((p) => p.split(/^第 /m));
  const order = pairs.filter((p) => p.includes('“圆锥销尖”') && p.includes('“锥形销尖”')).map((p) => p.indexOf('“圆锥销尖”') < p.indexOf('“锥形销尖”'));
  expect([...order].sort()).toEqual([false, true]);
  expect(prompts.join()).not.toContain('不同家族');
  expect(prompts.join()).toContain('US9000001B2 权利要求 1：');
});

it('结构方案选用的算已确认，作标准名称；选用其他名称的，确认的是标准名称', async () => {
  await useModels();
  copy.edit(STRUCTURES, (d) => { d.knowledge[2].structure_terms.pin_cone = 'no'; });
  await copy.save();
  await runMerge();
  expect(sameAs()).toMatchObject({ conical_pin_tip: 'pin_cone' });
  expect((await compared()).verdict).toBe('missing');
  // 复核有疑问的，确认以后仍不能据以判为缺少
  copy.edit(US, (d) => { element(d, 1).term_doubts = [{ term: 'conical_pin_tip', problem: '引文没有限定圆锥' }]; });
  await copy.save();
  expect((await compared()).verdict).not.toBe('missing');
});

it('模型答不了的，任务失败，名称照常使用；没有新名称时不再自动重来，重试时不重问已判断过的', async () => {
  await useModels();
  model.downFrom = 1;
  expect(await runMerge()).toMatchObject([{ kind: 'merge', state: 'failed' }]);
  expect(await shown('KR1020900000002')).toContain('锥形销尖');
  expect(await runMerge()).toEqual([]);
  model.downFrom = Infinity;
  copy.edit(SCHEMA, (d) => { d.structure_terms.push({ ...TIP, id: 'pin_point', name: '销的尖端' }); }).edit(KR, (d) => { element(d).structure_terms.push('pin_point'); });
  await copy.save();
  expect(await runMerge()).toEqual(MERGED);
  expect(Object.keys(sameAs())).toHaveLength(2);
});

it('没有设置模型、还有专利在抓取或拆解时，先不排', async () => {
  expect(await runMerge()).toEqual([]);
  await useModels();
  await db.insert(c.ingestJobs).values({ kind: 'split', request: 'US90000001', familyId: 'FAM-DEMO', place: {}, step: 'split', targets: [], state: 'running' } as any);
  await runBackground(options(), 'terms');
  expect((await jobs()).map((j) => j.kind)).toEqual(['split']);
});

it('标准名称自己没有专利用到了，还有其他名称时不删；都没有用到的一并删去', async () => {
  await useModels();
  await runMerge();
  const library = await loadLibrary({ db, root: copy.root });
  const patent = (id: string) => library.families[0]!.patents.find((p) => p.record.doc_id === id)!.record;
  const left = (gone: string[], cited: string[]) => {
    const changes = new Map();
    const before = { ...patent('US90000001'), independent_claims: gone.map((t) => ({ claim_no: 1, elements: [{ id: 'X', source_clause_quote: 'x', feature: 'x', structure_terms: [t] }] })) };
    const others = { ...library, families: [{ ...library.families[0]!, patents: library.families[0]!.patents.filter((p) => cited.includes(p.record.doc_id)) }] };
    dropUnusedTerms(others, changes, before as any, [], []);
    const now = (changes.get('domain/demo-hinge')?.content ?? library.records.get('domain/demo-hinge')!.content) as { structure_terms: StructureTerm[] };
    return now.structure_terms.map((t) => t.id).filter((t) => t === 'conical_pin_tip' || t === 'pin_cone');
  };
  expect(left(['conical_pin_tip'], ['KR1020900000002'])).toEqual(['conical_pin_tip', 'pin_cone']);
  expect(left(['pin_cone'], [])).toEqual([]);
});

it('正在抓取时不保存；没有采集功能时没有这些接口', async () => {
  await withFetchLock(db, async () => { expect((await split('two_leaves', '两片合页板')).message).toContain('正在抓取或改动记录'); });
  const customer = signedIn(buildApp({ db, splitTerm: () => Promise.reject(new Error('不应调用')) }), db);
  expect((await customer.inject({ url: '/api/terms' })).statusCode).toBe(404);
  expect((await customer.inject({ method: 'PUT', url: '/api/terms/two_leaves/split', payload: { names: ['两片合页板'] } })).statusCode).toBe(404);
  await customer.close();
});

it('升级时，两个新步骤沿用拆解和复核的模型', async () => {
  const rows = await db.insert(c.modelSettings).values(['甲', '乙'].map((name) => ({ name, api: 'openai' as const, url: 'https://llm.example.test/v1', model: name }))).returning();
  await db.insert(c.modelSteps).values([{ step: 'split', modelId: rows[0]!.id }, { step: 'review', modelId: rows[1]!.id }]);
  await db.execute(sql.raw(readFileSync(`${REPO}/packages/server/migrations/collection/0026_merge-terms.sql`, 'utf8').split('--> statement-breakpoint').at(-1)!));
  expect(await db.select().from(c.modelSteps)).toEqual(expect.arrayContaining([{ step: 'part_merge', modelId: rows[0]!.id }, { step: 'part_review', modelId: rows[1]!.id }]));
});

const STALE = 'warning DK-DEMO-AROUND 的来源已变，等待重新提炼';
const BY = { by: '示例', on: '2026-12-25' };
it.each([['作为新用语', null], ['并入通用用语', 'tapered_pin_end'], ['并入归并在它下面的名称', 'two_leaves']] as const)('以前提出、还没有发布的处理，归并以后仍能发布：%s', async (_, into) => {
  await useModels();
  await oldTermChange({ db, root: copy.root }, 'conical_pin_tip', into, BY);
  await runMerge();
  expect(sameAs()).toEqual({ pin_cone: 'conical_pin_tip' });
  expect(await publish()).toEqual({ status: 200, message: undefined });
  expect(sameAs()).toEqual(into === null ? { pin_cone: 'conical_pin_tip' } : into === 'two_leaves' ? { pin_cone: 'two_leaves' } : {});
});

it('已有规避参考的用语，别的名称并进来、拆开、或不再有结构方案选用时，都能写入，只标为来源已变', async () => {
  await useModels();
  // 结构方案选用了才算确认
  copy.edit(STRUCTURES, (d) => { d.knowledge[2].structure_terms.conical_pin_tip = 'no'; });
  const comparison = differencesOf(copy.library(), copy.library().families[0]!).find((x) => x.term.id === 'conical_pin_tip')!;
  copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => {
    d.knowledge.push({ ...aroundRecord(comparison, '不采用圆锥销尖，改用平头销轴'), record_id: 'DK-DEMO-AROUND', reviewed_by: null, sources: [...new Set(comparison.quotes.map((q) => q.source))], source_quotes: comparison.quotes, source_basis: { comparison: { family_id: 'FAM-DEMO', term: 'conical_pin_tip', hash: comparison.hash } } });
  });
  await copy.save();
  const issues = () => { const library = copy.library(); return [...library.issues, ...checkLibrary(library)].map((x) => `${x.level} ${x.message}`); };
  expect(issues()).toEqual([]);
  expect(await runMerge()).toContainEqual(MERGED[0]);
  expect(sameAs()).toEqual({ pin_cone: 'conical_pin_tip' });
  expect(issues()).toEqual([STALE]);
  expect((await split('conical_pin_tip', '锥形销尖')).status).toBe(200);
  expect((await publish()).status).toBe(200);
  expect(issues()).toEqual([]);
  copy.edit(STRUCTURES, (d) => { delete d.knowledge[2].structure_terms.conical_pin_tip; });
  expect(issues()).toEqual([STALE]);
});
