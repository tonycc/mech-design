import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, migrateAll, requeueInterrupted } from '@mech-design/server';
import { MODEL_STEPS, type ModelStep } from '@mech-design/shared';
import { fetchNow, importLibrary, type JobOptions, readLibrary, runNext, splitWaiting } from '@mech-design/wiki-compiler';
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
  await db.execute(sql`truncate review_items, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, pending_fetches, unplaced_families, label_failures, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  copy = new Copy();
  site = new Site(sampleApps());
  model = new Model();
});
afterEach(() => copy.dispose());

const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const FAM = 'FAM-US16000001';
const slot = (id: string) => `domain=demo-hinge&slot=${id}`;
async function useModels(steps: readonly ModelStep[] = MODEL_STEPS) {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values(steps.map((step) => ({ step, modelId: row!.id })));
}
const options = (): JobOptions => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } } });
const publish = () => importLibrary(db, readLibrary(copy.root));
/** 给品类增加部位并发布 */
async function addSlot(...slots: [id: string, name: string][]) {
  copy.edit(SCHEMA, (d) => { d.component_slots.push(...slots.map(([id, name]) => ({ id, name }))); }).pages();
  await publish();
}
async function call<T = any>(method: 'GET' | 'POST', path: string, app: { collection?: boolean; runsJobs?: boolean } = {}): Promise<{ status: number; body: T }> {
  const server = signedIn(buildApp({ db, collection: true, runsJobs: true, ...app }), db);
  try {
    const r = await server.inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload: {} }) });
    return { status: r.statusCode, body: r.json<T>() };
  } finally {
    await server.close();
  }
}
/** 拆解后会另排提炼设计知识的任务，只等这一个 */
const runUntil = async (id: number) => {
  for (let r = await runNext(options()); r; r = await runNext(options())) if (r.job.id === id) return r;
  return undefined;
};
const labels = async () => (await call<Api['review']>('GET', 'review')).body.labels;
const label = async () => {
  const { status, body } = await call('POST', 'domains/demo-hinge/label');
  expect(status).toBe(200);
  return body.jobId as number;
};
const job = async (id: number) => (await call<Api['job']>('GET', `jobs/${id}`)).body;
const messages = async (id: number) => (await job(id)).logs.map((l) => `${l.step} ${l.message}`);
const records = (family = FAMILY) => Object.fromEntries(readLibrary(copy.root).families.find((f) => f.where === family)!.patents.map((p) => [p.record.doc_id, p.record]));
const askedFor = () => model.asked.map((a) => a.step);

it('增加部位以后列出以前入库的家族；按它查询时注明件数，按原来的部位不注明', async () => {
  await publish();
  expect(await labels()).toEqual([]);
  await addSlot(['end_stop', '开度限位']);
  expect(await labels()).toEqual([{ domain: 'demo-hinge', name: '合页（虚构示例）', families: [{ familyId: 'FAM-DEMO', title: expect.any(String), slots: ['开度限位'], reason: null }], job: null }]);
  expect((await call<Api['todo']>('GET', 'todo')).body.review).toContainEqual(expect.objectContaining({ key: 'label-demo-hinge-FAM-DEMO', reason: '还没有标注：开度限位' }));
  // 没有采集功能时不能补标，也要知道查不全
  for (const collection of [true, false]) {
    for (const path of ['slot', 'patents']) {
      expect((await call('GET', `${path}?${slot('end_stop')}&countries=US`, { collection })).body.unchecked).toBe(1);
      expect((await call('GET', `${path}?${slot('pin_joint')}&countries=US`, { collection })).body.unchecked).toBe(0);
    }
    expect((await call('GET', `slot?${slot('end_stop')}`, { collection })).body.unchecked).toBe(1);
    expect((await call('GET', 'structures/ST-DEMO-001?countries=US', { collection })).body.unchecked).toBe(0);
    const ask = async (id: string) => {
      const server = signedIn(buildApp({ db, collection }), db);
      try {
        const r = await server.inject({ method: 'POST', url: '/api/mcp/tools/fetch_jurisdiction_fto_set', payload: { domain: 'demo-hinge', component_slots: [id], countries: ['US'] } });
        expect(r.statusCode, r.body).toBe(200);
        return r.json<Api['mcpTrial']>().result.families_not_checked_for_slot;
      } finally {
        await server.close();
      }
    };
    expect([await ask('end_stop'), await ask('pin_joint')]).toEqual([1, 0]);
  }
});

it('补标：标出一件就够，原来标的不动；以后不再列出，按新部位能查到', async () => {
  // 只用到标注部位的模型
  await useModels(['slots']);
  await addSlot(['end_stop', '开度限位']);
  const before = records();
  // 回答里没有原来的部位，也不去掉
  model.slots = ['end_stop'];
  const id = await label();
  // 已经排队的不另建
  expect(await label()).toBe(id);
  expect((await labels())[0]!.job).toBe(id);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(askedFor()).toEqual(['slots']);
  expect(await job(id)).toMatchObject({ kind: 'label', title: '合页（虚构示例）', state: 'done', problem: null });
  expect(await messages(id)).toEqual([expect.stringMatching(/^place .+：开度限位$/), 'publish 已发布 1 个家族']);
  const after = records();
  const changed = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
  expect(changed).toHaveLength(1);
  const [old, now] = [before[changed[0]!]!, after[changed[0]!]!];
  expect(now).toEqual({ ...old, domain_slots: { 'demo-hinge': [...(old.domain_slots['demo-hinge'] ?? []), 'end_stop'] }, slots_checked: { 'demo-hinge': ['pin_joint', 'end_stop'] } });
  expect(now.slots_checked_claims).toEqual(old.slots_checked_claims);
  expect(await labels()).toEqual([]);
  const found = (await call<Api['patents']>('GET', `patents?${slot('end_stop')}&countries=US`)).body;
  expect([found.families.map((f) => f.familyId), found.unchecked]).toEqual([['FAM-DEMO'], 0]);
  expect((await call('POST', 'domains/demo-hinge/label')).body.message).toBe('已经全部标注过，请刷新页面');
});

it('没有涉及也记下来，不再列出；答到以前判断过的部位不采用', async () => {
  await useModels();
  copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.domain_slots = {}; });
  await addSlot(['end_stop', '开度限位']);
  const before = records();
  model.slots = ['pin_joint'];
  const id = await label();
  await runNext(options());
  expect((await messages(id))[0]).toMatch(/：没有涉及开度限位$/);
  // 每件都看过才能说没有涉及
  expect(model.asked.length).toBeGreaterThan(1);
  for (const [doc, r] of Object.entries(records())) expect(r.domain_slots).toEqual(before[doc]!.domain_slots);
  expect(await labels()).toEqual([]);
  // 以后再增加部位，只问新的
  await addSlot(['oil_hole', '注油孔']);
  expect((await labels())[0]!.families[0]!.slots).toEqual(['注油孔']);
});

it('没有标成的留在待处理并写明原因，任务照常完成；自动拆解不碰它，再点只问没有答成的', async () => {
  await useModels();
  await addSlot(['end_stop', '开度限位']);
  model.slots = [];
  let first = true;
  model.special = (step) => {
    if (step !== 'slots' || !first) return undefined;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '不是 JSON' } }] });
  };
  const id = await label();
  await runNext(options());
  expect(await job(id)).toMatchObject({ state: 'done', problem: '1 个家族没有标成，还在待处理中' });
  expect((await messages(id))[0]).toContain('没有标成。');
  const [group] = await labels();
  expect(group).toMatchObject({ job: null, families: [{ familyId: 'FAM-DEMO', reason: expect.stringMatching(/./) }] });
  expect(Object.values(records()).some((r) => r.slots_pending)).toBe(false);
  const calls = model.asked.length;
  await splitWaiting({ db, root: copy.root, secret: undefined, call: { fetch: model.fetch } }, ['US90000001']);
  expect(model.asked).toHaveLength(calls);
  // 原来的部位有了结果，原因就不套用到以后增加的部位上
  copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.domain_slots['demo-hinge'].push('end_stop'); });
  await addSlot(['oil_hole', '注油孔']);
  expect((await labels())[0]!.families[0]).toMatchObject({ slots: ['注油孔'], reason: null });
  first = false;
  await label();
  await runNext(options());
  expect(await labels()).toEqual([]);
  expect(await db.select().from(c.labelFailures)).toEqual([]);
});

it('没有设置模型、连不上的停下，任务可以重试；标好的已经发布，重试不再问', async () => {
  await publish();
  await addSlot(['end_stop', '开度限位']);
  const id = await label();
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('还没有设置大模型') });
  await useModels();
  model.slots = [];
  // 第二件起连不上
  model.downFrom = 2;
  await call('POST', `jobs/${id}/retry`);
  expect(await runNext(options())).toMatchObject({ state: 'failed' });
  const done = Object.values(records()).filter((r) => r.slots_checked?.['demo-hinge']?.includes('end_stop'));
  expect(done).toHaveLength(1);
  model.downFrom = Infinity;
  const asked = model.asked.length;
  const all = Object.values(records()).filter((r) => r.slots_checked).length;
  await call('POST', `jobs/${id}/retry`);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(model.asked.length - asked).toBe(all - 1);
  expect(await labels()).toEqual([]);
});

it('标好以后、发布以前中断的，继续时只发布', async () => {
  await useModels();
  await addSlot(['end_stop', '开度限位']);
  model.slots = ['end_stop'];
  const id = await label();
  await runNext(options());
  // 退回到标完还没有发布的样子
  await db.update(c.ingestJobs).set({ state: 'running' }).where(eq(c.ingestJobs.id, id));
  await db.execute(sql`update patent_documents set slots_unchecked = '{"demo-hinge":["end_stop"]}'`);
  await requeueInterrupted(db);
  const calls = model.asked.length;
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(model.asked).toHaveLength(calls);
  expect(await labels()).toEqual([]);
});

it.each([['没有指明部位', {}], ['由人指明一处', { slots: ['pin_joint'] }]])('新家族%s：拆完后已按全部部位判断，不用补标', async (_, place) => {
  await useModels();
  await addSlot(['end_stop', '开度限位']);
  const result = await fetchNow(options(), 'US10000001B2', { domain: 'demo-hinge', ...place });
  expect(result.state).toBe('done');
  const patents = Object.values(records(`${DOMAIN}/records/patents/${FAM}`));
  const read = patents.filter((r) => r.parse_state === 'elements_done');
  expect(read.length).toBeGreaterThan(1);
  for (const r of read) expect(r.slots_checked).toEqual({ 'demo-hinge': ['pin_joint', 'end_stop'] });
  expect((await labels()).flatMap((l) => l.families.map((f) => f.familyId))).toEqual(['FAM-DEMO']);
  // 重拆时不顺带标以后新增的部位
  await addSlot(['oil_hole', '注油孔']);
  copy.edit(`${DOMAIN}/records/patents/${FAM}/US16000001.yaml`, (d) => { d.parse_state = 'not_split'; d.independent_claims = []; delete d.same_model_review; });
  model.asked = [];
  await splitWaiting({ db, root: copy.root, secret: undefined, call: { fetch: model.fetch } }, ['US16000001'], true);
  expect(askedFor()).not.toContain('slots');
});

it('家族另有失败的或等着抓取的任务，照样列出；正要拆解的先不列', async () => {
  await addSlot(['end_stop', '开度限位']);
  const job = { request: 'FAM-DEMO', familyId: 'FAM-DEMO' };
  await db.insert(c.ingestJobs).values([{ ...job, kind: 'retry', state: 'failed', step: 'split' }, { ...job, kind: 'members', state: 'queued', step: 'fetch' }]);
  expect(await labels()).toHaveLength(1);
  await db.update(c.ingestJobs).set({ state: 'running', step: 'split' });
  expect(await labels()).toEqual([]);
});

it('一个家族写入失败时停下，前面标好的已经发布；重试只补其余的', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2', { domain: 'demo-hinge' });
  await addSlot(['end_stop', '开度限位']);
  expect((await labels())[0]!.families).toHaveLength(2);
  model.slots = ['end_stop'];
  model.asked = [];
  const id = await label();
  // 第二次写入时提交失败
  await db.execute(sql.raw(`create sequence nth_write; create function fail_write() returns trigger language plpgsql as $$ begin
    if nextval('nth_write') = 2 then raise exception '模拟失败'; end if; return old; end $$;
    create constraint trigger fail_write after delete on records_commits deferrable initially deferred for each row execute function fail_write()`));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await runUntil(id)).toMatchObject({ state: 'failed', problem: expect.stringContaining('没有写入成功') });
  } finally {
    quiet.mockRestore();
    await db.execute(sql.raw('drop trigger fail_write on records_commits; drop function fail_write(); drop sequence nth_write'));
  }
  expect((await labels())[0]!.families).toHaveLength(1);
  const calls = model.asked.length;
  await call('POST', `jobs/${id}/retry`);
  expect(await runUntil(id)).toMatchObject({ state: 'done' });
  expect(model.asked.length - calls).toBe(1);
  expect(await labels()).toEqual([]);
});

it('有没还原的改动时，中途停下也不发布', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2', { domain: 'demo-hinge' });
  await addSlot(['end_stop', '开度限位']);
  model.asked = [];
  let asked = 0;
  model.slots = ['end_stop'];
  const id = await label();
  model.special = (step) => {
    // 第一个家族标完以后，写入没有生效、又没能还原
    if (step !== 'slots' || ++asked < 2) return undefined;
    return new Response('', { status: 500 });
  };
  await db.execute(sql.raw(`create function leave_commit() returns trigger language plpgsql as $$ begin
    insert into records_commits select old.*; return old; end $$;
    create trigger leave_commit after delete on records_commits for each row execute function leave_commit()`));
  try {
    expect(await runUntil(id)).toMatchObject({ state: 'failed', problem: expect.stringContaining('处理好以前不能发布') });
  } finally {
    await db.execute(sql.raw('drop trigger leave_commit on records_commits; drop function leave_commit(); delete from records_commits'));
  }
  expect((await labels())[0]!.families).toHaveLength(2);
});

it('以前没有标完的，补标后不用再标', async () => {
  await useModels();
  copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.slots_pending = true; delete d.slots_checked; delete d.slots_checked_claims; });
  await addSlot(['end_stop', '开度限位']);
  model.slots = [];
  await label();
  await runNext(options());
  expect(records()['US90000001']).toMatchObject({ slots_checked: { 'demo-hinge': ['pin_joint', 'end_stop'] } });
  expect(records()['US90000001']!.slots_pending).toBeUndefined();
  expect(await labels()).toEqual([]);
});

it('有以前没看过的权利要求时算作没有判断过，重拆时一并标注；少看一条的仍然有效', async () => {
  await useModels();
  const file = `${FAMILY}/US90000001.yaml`;
  await addSlot(['end_stop', '开度限位']);
  model.slots = [];
  await label();
  await runNext(options());
  expect(await labels()).toEqual([]);
  // 原来当作从属、没有看过的一条
  const last = records()['US90000001']!.slots_checked_claims!.at(-1)!;
  copy.edit(file, (d) => { d.slots_checked_claims.push('000000000000'); }).pages();
  await publish();
  expect(await labels()).toEqual([]);
  copy.edit(file, (d) => { d.slots_checked_claims = d.slots_checked_claims.filter((h: string) => h !== last); }).pages();
  await publish();
  expect((await labels())[0]!.families[0]!.slots).toEqual(['开度限位']);
  copy.edit(file, (d) => { d.parse_state = 'not_split'; d.independent_claims = []; delete d.same_model_review; });
  model.asked = [];
  model.slots = ['end_stop'];
  await splitWaiting({ db, root: copy.root, secret: undefined, call: { fetch: model.fetch } }, ['US90000001'], true);
  expect(askedFor()).toContain('slots');
  expect(records()['US90000001']!.domain_slots['demo-hinge']).toContain('end_stop');
  expect(records()['US90000001']!.slots_checked_claims).toContain(last);
});

it('不运行任务的门户和没有的品类不能补标', async () => {
  await addSlot(['end_stop', '开度限位']);
  expect((await call('POST', 'domains/demo-hinge/label', { runsJobs: false })).status).toBe(400);
  expect((await call('POST', 'domains/no-such/label')).status).toBe(404);
  expect((await call('POST', 'domains/demo-hinge/label', { collection: false })).status).toBe(404);
  expect(await db.select().from(c.ingestJobs).orderBy(asc(c.ingestJobs.id))).toEqual([]);
});
