import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, enqueueExtraction, enqueueFetch, enqueueJobs, hasPgroonga, migrateAll, requestExtraction, schema, withFetchLock } from '@mech-design/server';
import { claimsHash, MODEL_STEPS } from '@mech-design/shared';
import { changedFrom, enqueueRetries, enqueueScheduled, fetchNow, type JobOptions, patentHash, retryNow, reviewer, runBackground, runNext, withRecords } from '@mech-design/wiki-compiler';
import { Copy, REPO, whileFailing, wikiBody } from '../library.ts';
import { Model } from '../model.ts';
import { sampleApps, Site } from '../patent-site.ts';
import { signedIn } from '../login.ts';
import { jobRunner } from '../../scripts/job-runner.ts';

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
  await db.execute(sql`truncate knowledge_extractions, review_items, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, patent_pdfs, pending_fetches, model_settings, model_steps restart identity cascade`);
  await db.execute(sql`update schedules set enabled = true, days = 30, revision = 1, next_run_at = now() + interval '30 days'`);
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
const FAM = 'FAM-US16000001';
const DIR = `records/patents/${FAM}`;
const record = (id: string) => parse(readFileSync(copy.path(`${DIR}/${id}.yaml`), 'utf8'));
const record0 = () => copy.library().families[0]!.patents[0]!.record;
const down = () => new Response('', { status: 500 });
/** 发布以后接着提炼设计知识和写摘要的另算 */
const only = async () => {
  const rows = await db.select().from(c.ingestJobs).where(notInArray(c.ingestJobs.kind, ['knowledge', 'summary'])).orderBy(asc(c.ingestJobs.id));
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const published = async (id: string) => (await db.execute<{ s: string }>(sql`select parse_state as s from patent_documents where doc_id = ${id}`)).rows[0]?.s;
async function call<T = any>(method: 'GET' | 'POST' | 'PUT', path: string, { payload, ...app }: { payload?: object; collection?: boolean; runsJobs?: boolean; today?: () => string } = {}): Promise<{ status: number; body: T }> {
  const server = signedIn(buildApp({ db, collection: true, runsJobs: true, ...app }), db);
  try {
    const r = await server.inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload: payload ?? {} }) });
    return { status: r.statusCode, body: r.json<T>() };
  } finally {
    await server.close();
  }
}
const todo = async (today = '2026-01-01') => (await call<Api['todo']>('GET', 'todo', { today: () => today })).body;
const cutLock = async () => {
  const { rows } = await admin.db.execute<{ pid: number }>(sql`select l.pid, pg_terminate_backend(l.pid) from pg_locks l join pg_database d on d.oid = l.database where l.locktype = 'advisory' and d.datname = ${name}`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  // 电脑忙时连接要过一会儿才断开，锁也才放开
  for (const { pid } of rows) await vi.waitUntil(async () => !(await admin.db.execute(sql`select 1 from pg_stat_activity where pid = ${pid}`)).rowCount, { timeout: 10_000, interval: 50 });
};
const scheduleNow = (kind: 'status' | 'members') => db.update(c.schedules).set({ nextRunAt: sql`now() - interval '100 days'` }).where(eq(c.schedules.kind, kind));
async function drain() {
  const results = [];
  for (let r = await runNext(options()); r; r = await runNext(options())) results.push(r);
  return results;
}

it('一个任务从抓取做到发布拆解结果，每一步都有结果', async () => {
  await useModels();
  expect((await fetchNow(options(), 'US10000001B2')).state).toBe('done');
  const { id } = await only();
  const { body: job } = await call<Api['job']>('GET', `jobs/${id}`);
  expect(job).toMatchObject({ kind: 'fetch', state: 'queued', familyId: FAM, title: '铰链', problem: null });
  expect([...new Set(job.logs.map((l) => l.step))]).toEqual(['fetch', 'publish', 'pdf', 'split', 'publish_split']);
  expect(job.logs.map((l) => l.message)).toEqual(expect.arrayContaining(['US10000001B2：已取到', 'US16000001：已处理']));
  expect(await published('US16000001')).toBe('elements_done');
  // 列出取到的整个家族
  expect(job.file).toBeNull();
  expect(job.patents.map((p) => p.docId)).toContain('US16000001');
  const us = job.patents.find((p) => p.docId === 'US16000001')!;
  expect(us).toMatchObject({ country: 'US', parseState: 'elements_done', independent: expect.arrayContaining([1]) });
  expect(us.features).toBeGreaterThan(0);
  expect(us.claims).toBeGreaterThanOrEqual(us.independent.length);
  expect(us.lights.length).toBeGreaterThan(0);
  const [listed] = (await call<Api['jobs']>('GET', 'jobs?kinds=fetch')).body.rows;
  expect(listed).toMatchObject({ request: 'US10000001B2' });
  // 发布以后接着提炼设计知识，后台另起一个任务，算作最后一步
  expect(job).toMatchObject({ step: 'distil', distil: 'queued', finishedAt: null, origin: { reason: '首次抓取', via: '命令行' } });
  expect(job.steps).not.toContain('distil');
  expect(job.related).toHaveLength(1);
  expect((await drain()).map((r) => [r.job.kind, r.state])).toEqual([['knowledge', 'done']]);
  const { body: whole } = await call<Api['job']>('GET', `jobs/${id}`);
  expect(whole).toMatchObject({ id, state: 'done', distil: 'done', actId: id });
  expect(whole.steps).toHaveLength(6);
  expect(whole.logs.some((l) => l.step === 'distil')).toBe(true);
  expect(whole.finishedAt).not.toBeNull();
  expect((await todo()).jobs).toEqual([]);
});

it('没有设置模型时停在拆解，专利照常发布；设置后重试只拆解，不重新抓取', async () => {
  const failed = await fetchNow(options(), 'US10000001B2');
  expect(failed).toMatchObject({ state: 'failed', problem: expect.stringContaining('还没有设置大模型') });
  const { id, step } = await only();
  expect([step, await published('US16000001')]).toEqual(['split', 'not_split']);
  expect((await todo()).jobs).toMatchObject([{ id, problem: failed.problem }]);
  // 一件也没有拆成时，再重试也不提炼
  await call('POST', `jobs/${id}/retry`);
  expect(await runNext(options())).toMatchObject({ state: 'failed' });
  expect(await db.$count(c.ingestJobs)).toBe(1);
  await useModels();
  const asked = site.asked.length;
  expect((await call('POST', `jobs/${id}/retry`)).status).toBe(200);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect([site.asked.length, (await only()).state, await published('JP2019000001')]).toEqual([asked, 'done', 'elements_done']);
  expect((await todo()).jobs).toEqual([]);
  // 已经完成的不能再重试
  expect((await call('POST', `jobs/${id}/retry`)).body.message).toContain('状态已经变了');
});

it('拆解中途停下时已拆好的先发布，重试只拆其余的', async () => {
  await useModels();
  model.downFrom = 6;
  expect(await fetchNow(options(), 'US10000001B2')).toMatchObject({ state: 'failed', problem: expect.stringMatching(/\d 件没有处理完/) });
  const done = copy.library().families.find((f) => f.record.family_id === FAM)!.patents.filter((p) => p.record.parse_state === 'elements_done').map((p) => p.record.doc_id);
  expect(done.length).toBeGreaterThan(0);
  for (const id of done) expect(await published(id)).toBe('elements_done');
  model.downFrom = Infinity;
  model.asked = [];
  await call('POST', `jobs/${(await only()).id}/retry`);
  expect((await runNext(options()))?.state).toBe('done');
  expect(model.asked.filter((a) => a.step === 'split')).toHaveLength(6 - done.length);
});

it('拆解时服务中断：下次从中断处继续，已拆好的不重拆', async () => {
  await useModels();
  let splits = 0;
  model.special = (step) => {
    if (step === 'split' && ++splits === 3) void cutLock();
    return undefined;
  };
  const slow = { ...options(), split: { secret: undefined, call: { fetch: (async (...a: Parameters<typeof fetch>) => { const r = await model.fetch(...a); await new Promise((resolve) => setTimeout(resolve, 150)); return r; }) as typeof fetch } } };
  await expect(fetchNow(slow, 'US10000001B2')).rejects.toThrow('数据库连接断开');
  expect(await only()).toMatchObject({ state: 'running', step: 'split' });
  const asked = site.asked.length;
  const rest = copy.library().families.find((f) => f.record.family_id === FAM)!.patents.filter((p) => p.record.parse_state === 'not_split').length;
  expect(rest).toBeLessThan(6);
  model.special = undefined;
  model.asked = [];
  expect((await runNext(options()))?.state).toBe('done');
  expect([site.asked.length, model.asked.filter((a) => a.step === 'split').length, await published('US16000001')]).toEqual([asked, rest, 'elements_done']);
});

it('接连中断三次就停下，不再自动继续；点重试才继续', async () => {
  await enqueueJobs(db, 'fetch', ['US10000001B2']);
  await useModels();
  const dying = { ...options(), tools: { sleep: async () => cutLock(), fetch: site.fetch } };
  for (let i = 0; i < 3; i++) await expect(runNext(dying)).rejects.toThrow('数据库连接断开');
  expect(await runNext(options())).toBeUndefined();
  expect(await only()).toMatchObject({ state: 'failed', problem: '接连中断 3 次，已停下' });
  await call('POST', `jobs/${(await only()).id}/retry`);
  expect((await runNext(options()))?.state).toBe('done');
});

it('自动重试接连中断而停下的，不会自动重开，点重试才继续', async () => {
  await useModels();
  site.broken.set('JP7000001B2', down);
  await fetchNow(options(), 'US10000001B2');
  await drain();
  await db.update(c.pendingFetches).set({ nextTryAt: sql`now()` });
  await enqueueRetries(db, copy.root);
  const dying = { ...options(), tools: { sleep: async () => {}, fetch: (async () => { await cutLock(); return down(); }) as typeof fetch } };
  for (let i = 0; i < 3; i++) await expect(runNext(dying)).rejects.toThrow('数据库连接断开');
  expect(await runNext(options())).toBeUndefined();
  await enqueueRetries(db, copy.root);
  expect(await runNext(options())).toBeUndefined();
  const [stopped] = (await todo()).jobs;
  expect(stopped).toMatchObject({ kind: 'retry', state: 'failed', problem: '接连中断 3 次，已停下' });
  site.broken.clear();
  await call('POST', `jobs/${stopped!.id}/retry`);
  expect((await runNext(options()))?.state).toBe('done');
});

it('拆解时跳过的不算进展，后面的一直中断也会停下', async () => {
  await useModels();
  let refused: string | undefined;
  const o = options();
  o.split.call = { fetch: (async (url: string, init: RequestInit) => {
    const [system, prompt] = (JSON.parse(String(init.body)) as { messages: { content: string }[] }).messages.map((m) => m.content);
    if (system!.includes('"claims"')) {
      refused ??= prompt;
      if (prompt === refused) return Response.json({ error: { message: '拒绝' } }, { status: 400 });
      await cutLock();
    }
    return model.fetch(url, init);
  }) as typeof fetch };
  await expect(fetchNow(o, 'US10000001B2')).rejects.toThrow('数据库连接断开');
  for (let i = 0; i < 2; i++) await expect(runNext(o)).rejects.toThrow('数据库连接断开');
  expect(await runNext(o)).toBeUndefined();
  expect(await only()).toMatchObject({ state: 'failed', step: 'split', problem: '接连中断 3 次，已停下' });
});

it('别的操作占着锁时任务留在队列里；手动的排在自动的前面', async () => {
  await enqueueJobs(db, 'status', ['FAM-DEMO']);
  await enqueueJobs(db, 'fetch', ['US10000001B2']);
  await withFetchLock(db, () => expect(runNext(options())).rejects.toThrow('正在抓取或改动记录'));
  const states = async () => (await db.select().from(c.ingestJobs).orderBy(asc(c.ingestJobs.id))).map((j) => j.state);
  expect(await states()).toEqual(['queued', 'queued']);
  expect((await runNext(options()))?.job.kind).toBe('fetch');
  // 同一件事没有做完时不重复排队
  await enqueueJobs(db, 'status', ['FAM-DEMO']);
  expect(await states()).toEqual(['queued', 'failed']);
});

it('没取到的到时间自动重试并拆解；数据源停用时不排队', async () => {
  await useModels();
  site.broken.set('JP7000001B2', down);
  await fetchNow(options(), 'US10000001B2');
  await drain();
  await enqueueRetries(db, copy.root);
  expect(await runNext(options())).toBeUndefined();
  site.broken.clear();
  await db.update(c.pendingFetches).set({ nextTryAt: sql`now()` });
  await db.update(c.dataSources).set({ state: 'disabled' });
  await enqueueRetries(db, copy.root);
  expect(await runNext(options())).toBeUndefined();
  await db.update(c.dataSources).set({ state: 'enabled' });
  await enqueueRetries(db, copy.root);
  expect(await runNext(options())).toMatchObject({ job: { kind: 'retry', request: FAM }, state: 'done' });
  expect([await published('JP2019000001'), await db.$count(c.pendingFetches)]).toEqual(['elements_done', 0]);
});

it('重试取到了却没拆成，之后因另一件再次重试时一并拆完', async () => {
  await useModels();
  for (const p of ['JP7000001B2', 'DE102020000001B4']) site.broken.set(p, down);
  await fetchNow(options(), 'US10000001B2');
  site.broken.delete('JP7000001B2');
  model.asked = [];
  model.downFrom = 1;
  expect(await retryNow(options())).toMatchObject([{ state: 'failed' }]);
  model.downFrom = Infinity;
  await db.update(c.pendingFetches).set({ nextTryAt: sql`now()` });
  await enqueueRetries(db, copy.root);
  expect((await runNext(options()))?.state).toBe('done');
  expect(await published('JP2019000001')).toBe('elements_done');
});

it('一个家族重试出错时推迟再试，不影响其他家族', async () => {
  await useModels();
  const other = new Site([{ application: 'CN209900000001.0A', publications: ['CN333000001B'], status: 'Active' }, { application: 'US19/000,001', publications: ['US19000001B2'], status: 'Active' }]);
  const both = { ...options(), tools: { sleep: async () => {}, fetch: ((u: string) => (/CN333|US19000/.test(u) ? other : site).fetch(u)) as typeof fetch } };
  site.broken.set('JP7000001B2', down);
  other.broken.set('CN333000001B', down);
  await fetchNow(both, 'US10000001B2');
  await fetchNow(both, 'US19000001B2');
  other.broken.clear();
  site.broken.clear();
  // 排在前面的家族中途出错
  const results = await retryNow({ ...both, onLog: (level, _, job) => { if (job.request === FAM && level !== 'bad') throw new Error('磁盘已满'); } });
  expect(results.map((r) => [r.job.request, r.state])).toEqual([[FAM, 'failed'], ['FAM-US19000001', 'done']]);
  expect(await published('CN209900000001.0')).toBe('elements_done');
  const [pending] = await db.select().from(c.pendingFetches);
  expect([pending!.publication, pending!.failures, pending!.nextTryAt > new Date()]).toEqual(['JP7000001B2', 2, true]);
});

it('一个家族写入失败，不影响后面的家族写入', async () => {
  await useModels();
  const other = new Site([{ application: 'CN209900000001.0A', publications: ['CN333000001B'], status: 'Active' }, { application: 'US19/000,001', publications: ['US19000001B2'], status: 'Active' }]);
  const both = { ...options(), tools: { sleep: async () => {}, fetch: ((u: string) => (/CN333|US19000/.test(u) ? other : site).fetch(u)) as typeof fetch } };
  site.broken.set('JP7000001B2', down);
  other.broken.set('CN333000001B', down);
  await fetchNow(both, 'US10000001B2');
  await fetchNow(both, 'US19000001B2');
  other.broken.clear();
  site.broken.clear();
  // 第一次写入时提交失败，之后照常
  await whileFailing(db, (n) => n === 1, async () => {
    const results = await retryNow(both);
    expect(results).toMatchObject([{ state: 'failed', problem: expect.stringContaining('没有写入成功，记录没有改动') }, { state: 'done' }]);
  });
  expect(await published('CN209900000001.0')).toBe('elements_done');
  expect(await retryNow(both)).toMatchObject([{ state: 'done' }]);
});

it('定期任务到时间才排队，错过几次只补一次；数据源恢复后才开始', async () => {
  await enqueueScheduled(db, copy.root);
  expect(await db.$count(c.ingestJobs)).toBe(0);
  await scheduleNow('status');
  await db.update(c.dataSources).set({ pausedUntil: sql`now() + interval '1 hour'` });
  await enqueueScheduled(db, copy.root);
  expect(await db.$count(c.ingestJobs)).toBe(0);
  await db.update(c.dataSources).set({ pausedUntil: null });
  await enqueueScheduled(db, copy.root);
  await enqueueScheduled(db, copy.root);
  const families = copy.library().families.length;
  expect(await db.$count(c.ingestJobs)).toBe(families);
  const [{ nextRunAt } = { nextRunAt: new Date(0) }] = await db.select().from(c.schedules).where(eq(c.schedules.kind, 'status'));
  expect(Math.round((nextRunAt.getTime() - Date.now()) / 86_400_000)).toBe(30);
});

it('现有记录不合格时自动任务不排队，改好后照常', async () => {
  await useModels();
  site.broken.set('JP7000001B2', down);
  await fetchNow(options(), 'US10000001B2');
  await drain();
  await db.update(c.pendingFetches).set({ nextTryAt: sql`now()` });
  await scheduleNow('status');
  const family = `records/patents/FAM-DEMO/family.yaml`;
  copy.edit(family, (d) => d.members.push('JP1'));
  expect([await runBackground(options(), 'retry'), await runBackground(options(), 'schedule')]).toEqual([false, false]);
  await only();
  // 原因列入待办，手动的照常运行
  expect((await todo()).background).toMatchObject([{ kind: 'retry', message: expect.stringContaining('现有记录有') }, { kind: 'schedule' }]);
  await enqueueJobs(db, 'fetch', ['CN111000001B']);
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('现有记录有') });
  await db.update(c.ingestJobs).set({ state: 'closed' });
  copy.edit(family, (d) => d.members.pop());
  expect([await runBackground(options(), 'retry'), await runBackground(options(), 'schedule')]).toEqual([true, true]);
  expect((await todo()).background).toEqual([]);
  expect(await db.$count(c.ingestJobs)).toBe(4 + copy.library().families.length);
});

it('法律状态有变化的列入待查册，不改记录和灯号；取不到的不算变化，查册后移出', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  expect((await todo()).statuses).toEqual([]);
  const files = () => ['US16000001', 'EP20000001.1', 'JP2019000001', 'DE102020000001.2'].map((id) => readFileSync(copy.path(`${DIR}/${id}.yaml`), 'utf8'));
  const before = files();
  const of = (application: string) => site.apps.find((a) => a.application === application)!;
  of('US16/000,001').status = 'Expired - Fee Related';
  // 已授权的欧洲专利，总状态也要比
  of('EP20000001.1A').status = 'Expired - Lifetime';
  // 同是失效，写法不同不算
  of('JP2019000001A').status = 'Expired - Lifetime';
  site.broken.set('DE102020000001B4', down);
  await db.delete(c.rawFiles);
  // 手工录入的语种写法与网址里的不同
  copy.edit(`${DIR}/CN202010000001.5.yaml`, (d) => { d.text_language = 'zh-CN'; });
  site.asked.length = 0;
  await enqueueJobs(db, 'status', [FAM]);
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('1 件没有查到') });
  expect(site.asked).toContain('CN111000001B/zh');
  expect(files()).toEqual(before);
  expect((await todo()).statuses.map((s) => [s.docId, s.from, s.to])).toEqual([['EP20000001.1', 'Active', 'Expired - Lifetime'], ['US16000001', 'Active', 'Expired - Fee Related']]);
  // 重试只查没查到的
  site.broken.clear();
  site.asked.length = 0;
  await call('POST', `jobs/${(await todo()).jobs[0]!.id}/retry`);
  expect((await runNext(options()))?.state).toBe('done');
  expect(new Set(site.asked.map((a) => a.split('/')[0]))).toEqual(new Set(['DE102020000001B4']));

  copy.edit(`${DIR}/US16000001.yaml`, (d) => { d.rights = [{ countries: ['US'], public_source_status: 'INACTIVE_REPORTED', official_register_verified: true, status_light: 'WHITE', checked_by: '甲', checked_on: '2099-01-01' }]; });
  await copy.save();
  expect((await todo()).statuses.map((s) => s.docId)).toEqual(['EP20000001.1']);
  // 状态又变回去的，再查一次后移出
  of('EP20000001.1A').status = 'Active';
  await db.delete(c.rawFiles);
  await enqueueJobs(db, 'status', [FAM]);
  await drain();
  expect((await todo()).statuses).toEqual([]);
});

it('复查时原文页取不到的改看英文页', async () => {
  await useModels();
  const o = options();
  o.tools = { ...o.tools, fetch: (async (url: string) => (url.endsWith('JP7000001B2/ja') ? new Response('', { status: 404 }) : site.fetch(url))) as typeof fetch };
  await fetchNow(o, 'US10000001B2');
  await db.delete(c.rawFiles);
  site.apps.find((a) => a.application === 'JP2019000001A')!.status = 'Active';
  await enqueueJobs(db, 'status', [FAM]);
  expect((await runNext(o))?.state).toBe('done');
  expect((await todo()).statuses).toMatchObject([{ docId: 'JP2019000001', from: 'Expired - Fee Related', to: 'Active' }]);
  // 外观设计不筛查，也不能登记查册，不列
  await db.update(schema.patentDocuments).set({ patentRightType: 'design' }).where(eq(schema.patentDocuments.docId, 'JP2019000001'));
  expect((await todo()).statuses).toEqual([]);
  await db.update(schema.patentDocuments).set({ patentRightType: 'invention' }).where(eq(schema.patentDocuments.docId, 'JP2019000001'));
});

it('只有公开文本的，由 Pending 变为 Active 也算变化', () => {
  const pending = { ...record0(), grant_state: 'published_only' as const, rights: [{ countries: ['US'], public_source_status: 'PENDING' as const, official_register_verified: false, status_light: 'YELLOW' as const, note: '公开源标为 Pending（2026-01-01）' }] };
  expect([changedFrom(pending, 'Pending', 'Active'), changedFrom(pending, 'Pending', 'Pending')]).toEqual(['Pending', null]);
  const active = { ...pending, rights: [{ ...pending.rights[0]!, note: '公开源标为 Active（2026-01-01）' }] };
  expect(changedFrom(active, 'Active', 'Active')).toBeNull();
});

it('查找家族新成员：自动抓取、发布并拆解', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  site.apps.push({ application: 'CN202310000009.9A', publications: ['CN999000009B'], status: 'Active' });
  await db.delete(c.rawFiles);
  await enqueueJobs(db, 'members', [FAM]);
  const result = await runNext(options());
  expect(result?.state).toBe('done');
  const { body } = await call<Api['jobLogs']>('GET', `jobs/${result!.job.id}/logs`);
  expect(body.map((l) => l.message)).toContain('新成员：CN202310000009.9');
  expect([record('CN202310000009.9').parse_state, await published('CN202310000009.9')]).toEqual(['elements_done', 'elements_done']);
});

it('记录文件写坏时抓取任务标为失败并说明，不停在运行中', async () => {
  const file = `records/knowledge/basics.yaml`;
  copy.write(file, 'knowledge: [');
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await fetchNow(options(), 'US10000001B2').then((r) => r.state, (e: Error) => e.message)).toMatch(/failed|不合格|basics\.yaml/);
  await enqueueFetch(db, 'US10000001B2');
  expect(await runNext(options())).toMatchObject({ state: 'failed' });
  quiet.mockRestore();
  expect((await only()).state).toBe('failed');
});

describe('发布后提炼设计知识', () => {
  const extractions = () => db.$count(c.ingestJobs, eq(c.ingestJobs.kind, 'knowledge'));
  const splitAgain = (id: string) => reviewer({ db, root: copy.root, runsJobs: true }).splitAgain(id, patentHash(copy.library().families.flatMap((f) => f.patents).find((p) => p.record.doc_id === id)!), { by: '测试账号', on: '2026-12-20' });
  /** 当作升级以前入库的 */
  const forget = async () => {
    await db.delete(c.jobLogs);
    await db.delete(c.ingestJobs).where(eq(c.ingestJobs.kind, 'knowledge'));
    await db.delete(c.knowledgeExtractions);
  };
  it('以前入库的家族重试补到一件、出现新成员、退回重拆、再次抓取，都不自动提炼；点名提炼过的才排', async () => {
    await useModels();
    site.broken.set('JP7000001B2', down);
    await fetchNow(options(), 'US10000001B2');
    await drain();
    await forget();
    site.broken.clear();
    expect(await retryNow(options())).toMatchObject([{ state: 'done' }]);
    expect([await published('JP2019000001'), await extractions()]).toEqual(['elements_done', 0]);
    site.apps.push({ application: 'CN202310000009.9A', publications: ['CN999000009B'], status: 'Active' });
    await db.delete(c.rawFiles);
    await enqueueJobs(db, 'members', [FAM]);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect([await published('CN202310000009.9'), await extractions()]).toEqual(['elements_done', 0]);
    const again = async () => {
      expect(await splitAgain('US16000001')).not.toBeNull();
      expect(await runNext(options())).toMatchObject({ job: { kind: 'split' }, state: 'done' });
    };
    await again();
    expect(await fetchNow(options(), 'US10000001B2')).toMatchObject({ state: 'done' });
    await enqueueExtraction(db, [FAM]);
    expect(await extractions()).toBe(0);
    await requestExtraction(db, FAM);
    await drain();
    await again();
    expect(await db.select().from(c.ingestJobs).where(and(eq(c.ingestJobs.kind, 'knowledge'), eq(c.ingestJobs.state, 'queued')))).toHaveLength(1);
  });

  it('新家族写入后中断，续跑拆完仍会提炼', async () => {
    await useModels();
    const o = options();
    let cut = false;
    o.onLog = (_level, message) => { if (message === '已发布') cut = true; };
    o.split.call = { fetch: (async (url: string, init: RequestInit) => { if (cut) { cut = false; await cutLock(); } return model.fetch(url, init); }) as typeof fetch };
    await expect(fetchNow(o, 'US10000001B2')).rejects.toThrow('数据库连接断开');
    expect((await drain()).map((r) => [r.job.kind, r.state])).toEqual([['fetch', 'done'], ['knowledge', 'done']]);
  });

  it('有一件始终拆不成的，拆好的照常发布并提炼，任务仍报失败', async () => {
    await useModels();
    let refused: string | undefined;
    model.special = (step, prompt) => {
      if (step !== 'split') return undefined;
      refused ??= prompt;
      return prompt === refused ? Response.json({ error: { message: '拒绝' } }, { status: 400 }) : undefined;
    };
    expect(await fetchNow(options(), 'US10000001B2')).toMatchObject({ state: 'failed', problem: expect.stringMatching(/\d 件没有处理完/) });
    expect((await drain()).map((r) => [r.job.kind, r.state])).toEqual([['knowledge', 'done']]);
    // 还有没拆的，来源变了也照常更新
    const id = (await db.select().from(c.knowledgeExtractions))[0]!.docId!;
    copy.edit(`${DIR}/${id}.text.json`, (d) => { d.description = 'Door hinge. New words.'; });
    expect(await runBackground(options(), 'knowledge')).toBe(true);
    expect(await runNext(options())).toMatchObject({ job: { kind: 'knowledge' }, state: 'done' });
  });
});

describe('写家族摘要', () => {
  const summaries = () => runBackground(options(), 'summaries');
  const family = () => copy.library().families.find((f) => f.record.family_id === 'FAM-DEMO')!.record;
  const jobs = () => db.select().from(c.ingestJobs).where(eq(c.ingestJobs.kind, 'summary')).orderBy(asc(c.ingestJobs.id));
  const shown = async () => (await call<Api['patents']>('GET', 'patents?countries=US')).body.families.find((f) => f.familyId === 'FAM-DEMO')!.summary;
  it('没有设置模型的不排队，查询时用原文代替；设置后自动写，写好的不再排', async () => {
    expect([await summaries(), await jobs()]).toEqual([true, []]);
    expect(await shown()).toMatchObject({ text: null, claims: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('A hinge comprising') })]) });
    await useModels();
    await summaries();
    expect(await runNext(options())).toMatchObject({ job: { kind: 'summary', request: 'FAM-DEMO' }, state: 'done' });
    expect(family()).toMatchObject({ summary: '铰链的页板和销轴', summary_basis: expect.any(String) });
    expect(family().summary_problem).toBeUndefined();
    expect(await shown()).toMatchObject({ text: '铰链的页板和销轴', problem: null });
    await summaries();
    expect(await jobs()).toHaveLength(1);
  });
  it('复核仍不通过的用最后一版并附上问题，不进待处理', async () => {
    await useModels();
    model.special = (step) => (step === 'summary_review' ? Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":false,"problem":"漏了压入页板的一种"}' } }] }) : undefined);
    await summaries();
    expect((await runNext(options()))?.state).toBe('done');
    expect(await shown()).toMatchObject({ text: '铰链的页板和销轴', problem: '漏了压入页板的一种' });
    expect(await db.$count(c.reviewItems)).toBe(0);
  });
  it('权利要求变了，旧摘要不再用，自动重写；写的时候变了的不写入', async () => {
    await useModels();
    await summaries();
    await runNext(options());
    const old = family().summary_basis;
    const confirm = (kind: string) => copy.edit('records/patents/FAM-DEMO/US90000001.yaml', (d) => {
      d.confirmed_claim_kinds = [{ claim_no: 5, kind, hash: claimsHash(JSON.parse(readFileSync(copy.path('records/patents/FAM-DEMO/US90000001.text.json'), 'utf8')).claims), confirmed_by: '示例', confirmed_on: '2026-12-01' }];
      Object.assign(d, { to_confirm_claim_numbers: [], parse_state: 'not_split', independent_claims: [], independent_claim_numbers: kind === 'independent' ? [1, 3, 5] : [1, 3] });
    });
    confirm('independent');
    expect((await shown()).text).toBeNull();
    await summaries();
    let changed = false;
    model.special = (step) => { if (step === 'summary' && !changed) { changed = true; confirm('dependent'); } return undefined; };
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    // 确认为从属的与原来写摘要时相同，不用再写
    expect(family().summary_basis).toBe(old);
    confirm('independent');
    await summaries();
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(family().summary_basis).not.toBe(old);
    expect((await shown()).text).toBe('铰链的页板和销轴');
  });
  it('出错的隔一天再试，不反复花钱；人关闭的同样内容不再排', async () => {
    await useModels();
    model.downFrom = 1;
    await summaries();
    expect((await runNext(options()))?.state).toBe('failed');
    await summaries();
    expect((await jobs()).map((j) => j.state)).toEqual(['failed']);
    await db.update(c.ingestJobs).set({ finishedAt: sql`now() - interval '2 days'` });
    await summaries();
    expect((await jobs()).some((j) => j.state === 'queued')).toBe(true);
    await db.update(c.ingestJobs).set({ state: 'closed' });
    await summaries();
    expect((await jobs()).every((j) => j.state === 'closed')).toBe(true);
  });
});

it('任务列表分页：没做完的在前，页与页不重不漏，页码不对时退回有内容的页', async () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n));
  await db.insert(c.ingestJobs).values([
    ...Array.from({ length: 45 }, (_, i) => ({ kind: 'fetch' as const, request: `US${i}B2`, state: 'done' as const, step: 'publish_split' as const, startedAt: at(i % 9), finishedAt: at(i % 9) })),
    { kind: 'fetch', request: 'US99B2', state: 'queued', step: 'fetch', startedAt: at(0) },
    { kind: 'merge', request: '', state: 'done', step: 'publish' },
  ]);
  const read = async (page: string) => (await call<Api['jobs']>('GET', `jobs?kinds=fetch${page}`)).body;
  const pages = await Promise.all(['', '&page=2', '&page=3'].map(read));
  expect(pages.map((p) => [p.total, p.page, p.rows.length])).toEqual([[46, 1, 20], [46, 2, 20], [46, 3, 6]]);
  expect(pages[0]!.rows[0]!.request).toBe('US99B2');
  expect(new Set(pages.flatMap((p) => p.rows.map((r) => r.id))).size).toBe(46);
  for (const [asked, page] of [['99', 3], ['0', 1], ['-1', 1], ['x', 1], ['', 1]] as const) expect((await read(`&page=${asked}`)).page, asked).toBe(page);
  expect((await call<Api['jobs']>('GET', 'jobs?kinds=split&page=2')).body).toEqual({ total: 0, page: 1, rows: [] });
});

it('任务详情列出同一家族的全部任务和各自走过的步骤，连同没有认出家族就停下的；别的家族不列', async () => {
  const rows = await db.insert(c.ingestJobs).values([
    { kind: 'fetch', request: 'US1B2', state: 'failed', step: 'fetch' },
    { kind: 'fetch', request: 'US1B2', state: 'done', step: 'publish_split', familyId: FAM },
    { kind: 'pdf', request: FAM, state: 'running', step: 'pdf', familyId: FAM },
    { kind: 'fetch', request: 'US2B2', state: 'failed', step: 'fetch' },
    { kind: 'pdf', request: 'FAM-OTHER', state: 'done', step: 'pdf', familyId: 'FAM-OTHER' },
    { kind: 'merge', request: '', state: 'done', step: 'publish' },
  ]).returning({ id: c.ingestJobs.id });
  const ids = rows.map((r) => r.id);
  await db.insert(c.jobLogs).values((['fetch', 'publish', 'publish'] as const).map((step) => ({ jobId: ids[1]!, step, level: 'ok' as const, message: '示例' })));
  const related = async (i: number) => (await call<Api['job']>('GET', `jobs/${ids[i]}`)).body.related;
  const family = [ids[2], ids[1], ids[0]];
  for (const i of [0, 1, 2]) expect((await related(i)).map((r) => r.id), String(i)).toEqual(family);
  expect((await related(1)).map((r) => [r.kind, r.state, [...r.steps].sort()])).toEqual([['pdf', 'running', []], ['fetch', 'done', ['fetch', 'publish']], ['fetch', 'failed', []]]);
  for (const i of [3, 4, 5]) expect((await related(i)).map((r) => r.id), String(i)).toEqual([ids[i]]);
});

it('同族里用另一个专利号抓取、没认出家族就停下的，也列在一起', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  const [doc] = (await db.execute<{ family: string; other: string }>(sql`select family_id as family, effective_publication as other from patent_documents where family_id = ${FAM} and effective_publication <> 'US10000001B2' order by doc_id limit 1`)).rows;
  const [stopped] = await db.insert(c.ingestJobs).values([
    { kind: 'fetch', request: doc!.other, state: 'failed', step: 'fetch' },
  ]).returning({ id: c.ingestJobs.id });
  const related = async (id: number) => (await call<Api['job']>('GET', `jobs/${id}`)).body.related.map((r) => r.id);
  const main = (await db.select().from(c.ingestJobs).where(eq(c.ingestJobs.request, 'US10000001B2')))[0]!.id;
  expect(await related(main)).toEqual(await related(stopped!.id));
  expect(await related(main)).toEqual(expect.arrayContaining([main, stopped!.id]));
});

type Seed = Partial<typeof c.ingestJobs.$inferInsert> & { kind: (typeof c.ingestJobs.$inferInsert)['kind'] };
/** 依次排在前一个之后，做完的一分钟后结束 */
const seed = async (...rows: Seed[]) => (await db.insert(c.ingestJobs).values(rows.map((r, i) => {
  const startedAt = r.startedAt ?? new Date(Date.UTC(2026, 0, 1, i));
  return { request: FAM, familyId: FAM, state: 'done' as const, step: 'publish_split' as const, startedAt, finishedAt: ['queued', 'running'].includes(r.state ?? 'done') ? null : new Date(startedAt.getTime() + 60_000), ...r };
})).returning({ id: c.ingestJobs.id })).map((r) => r.id);
const patentJobs = async (query = '') => (await call<Api['patentJobs']>('GET', `jobs/patents${query}`)).body;
const jobOf = async (id: number) => (await call<Api['job']>('GET', `jobs/${id}`)).body;
const lostPatents = async () => (await call<Api['badges']>('GET', 'badges')).body.fetch;

it('提炼失败算在这次抓取上：专利照常查询，重试只重做这一步，关闭后不再算失败', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  const { id } = await only();
  const [part] = await db.select().from(c.ingestJobs).where(eq(c.ingestJobs.kind, 'knowledge'));
  expect(part).toMatchObject({ parentId: id, origin: { reason: '专利拆解完成', via: '系统自动' } });
  const fail = () => db.update(c.ingestJobs).set({ state: 'failed', problem: '模型没有回应', finishedAt: sql`now()` }).where(eq(c.ingestJobs.id, part!.id));
  await fail();
  const failed = { id, kind: 'fetch', state: 'failed', step: 'distil', problem: '模型没有回应', actId: part!.id };
  const job = await jobOf(id);
  expect(job).toMatchObject(failed);
  expect(job.patents.find((p) => p.docId === 'US16000001')).toMatchObject({ parseState: 'elements_done' });
  expect((await patentJobs('?state=failed')).rows).toMatchObject([{ ...failed, name: 'US10000001B2' }]);
  expect(await lostPatents()).toBe(1);
  // 从待办按提炼的编号打开，看到的是那次抓取
  expect((await todo()).jobs.map((j) => j.id)).toEqual([part!.id]);
  expect(await jobOf(part!.id)).toMatchObject({ id, opened: { id, kind: 'fetch' } });

  expect((await call('POST', `jobs/${job.actId}/retry`)).status).toBe(200);
  expect((await jobOf(id)).state).toBe('queued');
  const read = site.asked.length;
  expect((await drain()).map((r) => r.job.kind)).toEqual(['knowledge']);
  expect(site.asked).toHaveLength(read);
  expect(await jobOf(id)).toMatchObject({ state: 'done', distil: 'done', problem: null });
  expect(await lostPatents()).toBe(0);

  await fail();
  expect((await call('POST', `jobs/${part!.id}/close`)).status).toBe(200);
  const closed = await jobOf(id);
  // 关闭以后不再提示旧的原因
  expect(closed).toMatchObject({ state: 'done', actId: id, problem: null });
  expect(closed.steps).not.toContain('distil');
  expect(await lostPatents()).toBe(0);
});

it('抓取没有拆完就关闭了，名下失败的提炼仍能重试和关闭', async () => {
  const [fetched, part] = await seed({ kind: 'fetch', request: 'US1B2', state: 'failed', step: 'split', problem: '拆解示例' }, { kind: 'knowledge', state: 'failed', step: 'review', problem: '提炼示例' });
  await db.update(c.ingestJobs).set({ parentId: fetched! }).where(eq(c.ingestJobs.id, part!));
  expect(await jobOf(fetched!)).toMatchObject({ state: 'failed', step: 'split', problem: '拆解示例', actId: fetched });
  await call('POST', `jobs/${fetched}/close`);
  expect(await jobOf(part!)).toMatchObject({ id: fetched, state: 'failed', step: 'distil', problem: '提炼示例', actId: part });
  expect(await lostPatents()).toBe(1);
  await call('POST', `jobs/${part}/close`);
  expect((await jobOf(part!)).state).toBe('closed');
  expect(await lostPatents()).toBe(0);
});

it('同族另一件重新拆解成功，不算解决了这一件的失败', async () => {
  await seed({ kind: 'fetch', request: 'US1B2' }, { kind: 'split', request: 'US1', state: 'failed', step: 'split', problem: '示例' }, { kind: 'split', request: 'JP1' });
  expect((await patentJobs('?state=failed')).rows).toMatchObject([{ kind: 'split', request: 'US1' }]);
  await seed({ kind: 'split', request: 'US1', state: 'done', startedAt: new Date(Date.UTC(2026, 0, 2)) });
  expect((await patentJobs('?state=failed')).total).toBe(0);
});

it('点了立即运行、还没排上又改了间隔的，下次自动运行不算是谁发起的', async () => {
  const by = async () => (await db.select().from(c.schedules).where(eq(c.schedules.kind, 'status')))[0]!.requestedBy;
  const put = (days: number, revision: number) => call('PUT', 'schedules/status', { payload: { revision, settings: { days, enabled: true } } });
  await call('POST', 'schedules/status/run');
  await put(30, 1);
  expect(await by()).not.toBeNull();
  await put(7, 2);
  expect(await by()).toBeNull();
});

it('抓取重新来过以后，以前的提炼不算在它名下；别的任务引起的提炼单独列', async () => {
  const [fetched, , apart] = await seed(
    { kind: 'fetch', request: 'US1B2' },
    { kind: 'knowledge', state: 'failed', step: 'review', problem: '示例' },
    { kind: 'knowledge', step: 'publish' },
  );
  await db.update(c.ingestJobs).set({ parentId: fetched! }).where(eq(c.ingestJobs.state, 'failed'));
  expect((await jobOf(fetched!)).related.map((r) => [r.id, r.state, r.step])).toEqual([[apart, 'done', 'publish'], [fetched, 'failed', 'distil']]);
  await db.update(c.ingestJobs).set({ startedAt: new Date(Date.UTC(2026, 0, 2)) }).where(eq(c.ingestJobs.id, fetched!));
  const again = await jobOf(fetched!);
  expect(again).toMatchObject({ state: 'done', distil: null });
  expect(again.related).toHaveLength(3);
});

it('抓取时没有提炼、后来单独提炼成功的，按整件写明；还没做成的和更早的不算', async () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  const [, fetched, later] = await seed(
    { kind: 'knowledge', step: 'publish', startedAt: day(1) },
    { kind: 'fetch', request: 'US1B2', startedAt: day(2) },
    { kind: 'knowledge', state: 'failed', step: 'review', problem: '示例', startedAt: day(3) },
  );
  expect(await jobOf(fetched!)).toMatchObject({ id: fetched, distil: null, distilledLater: false });
  await db.update(c.ingestJobs).set({ state: 'done', problem: null }).where(eq(c.ingestJobs.id, later!));
  // 从哪一条打开都一样；处理记录里的每一条不带这一项
  for (const id of [fetched!, later!]) expect(await jobOf(id)).toMatchObject({ id: fetched, state: 'done', distil: null, distilledLater: true });
  expect((await jobOf(fetched!)).related.some((r) => 'distilledLater' in r)).toBe(false);
  // 排队比抓取早，做成比抓取晚
  await db.update(c.ingestJobs).set({ startedAt: day(1) }).where(eq(c.ingestJobs.id, later!));
  expect((await jobOf(fetched!)).distilledLater).toBe(true);
  // 后来另一次抓取自己接着提炼成功的也算
  const [again] = await seed({ kind: 'fetch', request: 'US1B2', startedAt: day(4) });
  await db.update(c.ingestJobs).set({ parentId: again!, startedAt: day(5), finishedAt: day(6) }).where(eq(c.ingestJobs.id, later!));
  await db.insert(c.jobLogs).values((['fetch', 'split'] as const).map((step) => ({ jobId: fetched!, step, level: 'ok' as const, message: '示例' })));
  expect(await jobOf(fetched!)).toMatchObject({ id: fetched, distil: null, distilledLater: true });
});

it('以前那次抓取留下的提炼失败，由后来这次接着做：关闭旧的，不改挂到这次名下', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  const first = await only();
  await db.update(c.ingestJobs).set({ state: 'failed', problem: '示例' }).where(eq(c.ingestJobs.kind, 'knowledge'));
  const [second] = await seed({ kind: 'fetch', request: 'US10000001B2' });
  await enqueueExtraction(db, [FAM], { reason: '专利拆解完成', via: '系统自动' }, second!);
  const parts = await db.select({ state: c.ingestJobs.state, parentId: c.ingestJobs.parentId }).from(c.ingestJobs).where(eq(c.ingestJobs.kind, 'knowledge')).orderBy(asc(c.ingestJobs.id));
  expect(parts).toEqual([{ state: 'closed', parentId: first.id }, { state: 'queued', parentId: second }]);
});

it('一件专利一行：各国的专利号合在一起，正在做的优先，其次是没有解决的失败，再次是最近一次', async () => {
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  await db.execute(sql`truncate ingest_jobs, job_logs cascade`);
  const other = (await db.execute<{ other: string }>(sql`select effective_publication as other from patent_documents where family_id = ${FAM} and effective_publication <> 'US10000001B2' order by doc_id limit 1`)).rows[0]!.other;
  const [, , checked] = await seed(
    { kind: 'fetch', request: 'US10000001B2' },
    { kind: 'fetch', request: other, familyId: null, state: 'closed', step: 'fetch' },
    { kind: 'status', step: 'check' },
    { kind: 'upload', request: 'US7B2', familyId: 'FAM-UPLOADED' },
    { kind: 'split', request: 'US8', familyId: 'FAM-SPLIT' },
    { kind: 'merge', request: '', familyId: null },
  );
  const row = async () => {
    const { total, rows } = await patentJobs();
    expect([total, rows.length]).toEqual([1, 1]);
    return rows[0]!;
  };
  // 显示最近抓取用的专利号；只上传过、只重拆过的不列
  expect(await row()).toMatchObject({ id: checked, kind: 'status', name: other, title: '铰链' });
  const later = (h: number) => new Date(Date.UTC(2026, 0, 2, h));
  const [lost] = await seed({ kind: 'pdf', state: 'failed', step: 'pdf', problem: '示例', startedAt: later(0) });
  await seed({ kind: 'members', startedAt: later(1) });
  expect((await row()).id).toBe(lost);
  expect(await lostPatents()).toBe(1);
  // 详情固定显示抓取，另外指出这件失败的
  const shown = await jobOf(lost!);
  expect(shown).toMatchObject({ kind: 'fetch', opened: { id: lost, kind: 'pdf' } });
  expect(shown.related.filter((r) => r.first).map((r) => r.id)).toEqual([lost]);
  // 后来做成了，就不再算
  const [solved] = await seed({ kind: 'pdf', step: 'pdf', startedAt: later(2) });
  expect((await row()).id).toBe(solved);
  expect(await lostPatents()).toBe(0);
  const [running] = await seed({ kind: 'retry', state: 'running', step: 'fetch', startedAt: later(0) });
  expect(await row()).toMatchObject({ id: running, finishedAt: null });
  expect((await patentJobs('?state=busy')).total).toBe(1);
  expect((await patentJobs('?state=done')).total).toBe(0);
  expect((await call('GET', 'jobs/patents?state=nope')).body.message).toBe('没有这种状态');
});

it('一件正文也没有取到的不算完成；取到一件的、后来又取到的照常', async () => {
  const [bare, partly] = await seed({ kind: 'fetch', request: 'US1B2', familyId: 'FAM-BARE', step: 'publish' }, { kind: 'fetch', request: 'US2B2', familyId: 'FAM-PARTLY', step: 'publish' });
  const note = (jobId: number, message: string) => ({ jobId, step: 'fetch' as const, level: 'warn' as const, message });
  await db.insert(c.jobLogs).values([note(bare!, 'US1B2：未取到原文。原件里没有权利要求'), note(bare!, 'JP1B2：解析失败'), note(partly!, 'US2B2：未取到原文'), note(partly!, 'JP2B2：说明书不全')]);
  expect((await patentJobs('?state=textless')).rows.map((r) => [r.id, r.textless])).toEqual([[bare, true]]);
  expect((await patentJobs('?state=done')).rows.map((r) => r.id)).toEqual([partly]);
  expect((await patentJobs()).total).toBe(2);
  const job = await jobOf(bare!);
  expect(job).toMatchObject({ state: 'done', textless: true, registered: false, apart: false, patents: [], extraction: null });
  expect(job.related[0]).toMatchObject({ textless: true });
  // 之后又复查过，列表仍按整件专利写明；复查那一条自己不算
  const [check] = await seed({ kind: 'status', request: 'FAM-BARE', familyId: 'FAM-BARE', step: 'check', startedAt: new Date(Date.UTC(2026, 1, 1)) });
  expect((await patentJobs('?state=textless')).rows.map((r) => [r.id, r.textless])).toEqual([[check, true]]);
  expect((await jobOf(check!)).related.map((r) => [r.id, r.textless])).toEqual([[check, false], [bare, true]]);
  // 以前取到过一件、这次只重试缺的，不算一件也没有取到
  const [retry] = await seed({ kind: 'retry', request: 'FAM-PARTLY', familyId: 'FAM-PARTLY', step: 'publish', startedAt: new Date(Date.UTC(2026, 1, 2)) });
  await db.insert(c.jobLogs).values(note(retry!, 'US2B2：未取到原文'));
  expect((await patentJobs('?state=done')).rows.map((r) => [r.id, r.textless])).toEqual([[retry, false]]);
  // 库里已经有正文的不再这样写
  await db.update(c.ingestJobs).set({ familyId: (await db.execute<{ f: string }>(sql`select family_id as f from patent_documents where parse_state = 'elements_done' limit 1`)).rows[0]!.f }).where(eq(c.ingestJobs.id, bare!));
  expect((await jobOf(bare!)).textless).toBe(false);
});

it('抓取失败、没有认出家族的，仍列出库里现有的专利；另有单独的提炼任务要写明', async () => {
  const { familyId, publication } = (await db.select({ familyId: schema.patentDocuments.familyId, publication: schema.patentDocuments.effectivePublication }).from(schema.patentDocuments).where(eq(schema.patentDocuments.parseState, 'elements_done')).limit(1))[0]!;
  const own = { request: familyId, familyId };
  const [lost, check] = await seed({ kind: 'fetch', request: publication, familyId: null, state: 'failed', step: 'fetch' }, { kind: 'status', step: 'check', ...own });
  for (const id of [lost!, check!]) {
    const job = await jobOf(id);
    expect(job).toMatchObject({ id: lost, apart: false, hasSplit: true });
    expect(job.patents.map((p) => p.publication)).toContain(publication);
  }
  await seed({ kind: 'knowledge', step: 'publish', ...own });
  expect((await jobOf(lost!)).related.map((r) => r.apart)).toEqual([true, true, true]);
});

it('详情固定显示走得最完整的那次抓取，一样完整的取最早；没有抓取过的显示打开的这一个', async () => {
  const [short, whole, twin, split] = await seed({ kind: 'fetch', request: 'US1B2' }, { kind: 'fetch', request: 'US1B2' }, { kind: 'upload', request: 'US1B2' }, { kind: 'split', request: 'US1' });
  await db.insert(c.jobLogs).values([[short!, 'fetch'], ...[whole!, twin!].flatMap((id) => [[id, 'fetch'], [id, 'publish']])].map(([jobId, step]) => ({ jobId: jobId as number, step: step as 'fetch', level: 'ok' as const, message: '示例' })));
  for (const id of [short, whole, twin, split]) expect(await jobOf(id!), String(id)).toMatchObject({ id: whole, opened: { id } });
  const [alone] = await seed({ kind: 'status', request: 'FAM-ALONE', familyId: 'FAM-ALONE', step: 'check' });
  expect(await jobOf(alone!)).toMatchObject({ id: alone, kind: 'status' });
  expect((await call<Api['jobLogs']>('GET', `jobs/${whole}/logs`)).body.map((l) => l.step)).toEqual(['fetch', 'publish']);
});

it('记下为什么发起、由谁发起；以前的任务没有记录', async () => {
  const origin = async (kind: 'status' | 'members' | 'fetch') => (await db.select({ origin: c.ingestJobs.origin }).from(c.ingestJobs).where(eq(c.ingestJobs.kind, kind)).orderBy(asc(c.ingestJobs.id)))[0]?.origin;
  await useModels();
  await fetchNow(options(), 'US10000001B2');
  await drain();
  await scheduleNow('status');
  await call('POST', 'schedules/members/run');
  await enqueueScheduled(db, copy.root);
  expect(await origin('status')).toEqual({ reason: '到了复查时间，每 30 天一次', via: '系统定期任务' });
  expect(await origin('members')).toEqual({ reason: '手动开始定期任务', by: expect.any(String), via: '定期任务' });
  expect((await db.select().from(c.schedules)).map((s) => s.requestedBy)).toEqual([null, null]);
  await enqueueFetch(db, 'US10000001B2');
  const fetches = await db.select({ origin: c.ingestJobs.origin }).from(c.ingestJobs).where(eq(c.ingestJobs.kind, 'fetch')).orderBy(asc(c.ingestJobs.id));
  expect(fetches.map((f) => f.origin?.reason)).toEqual(['首次抓取', '再次抓取']);
  const [old] = await seed({ kind: 'status', request: 'FAM-OLD', familyId: 'FAM-OLD', step: 'check' });
  expect((await jobOf(old!)).origin).toBeNull();
});

it('关闭后不再列入待办；不运行任务的门户不能重试；没有采集功能时没有这些页面', async () => {
  await fetchNow(options(), 'US10000001B2');
  const { id } = await only();
  expect((await call('POST', `jobs/${id}/retry`, { runsJobs: false })).body.message).toContain('不运行任务');
  expect((await call('POST', `jobs/${id}/close`)).status).toBe(200);
  expect([(await todo()).jobs, (await only()).state]).toEqual([[], 'closed']);
  expect((await call('POST', 'jobs/999/retry')).status).toBe(404);
  expect((await call('GET', 'jobs?kinds=nope')).body.message).toBe('没有这种任务');
  for (const path of ['todo', 'jobs', 'schedules']) expect((await call('GET', path, { collection: false })).status).toBe(404);
});

it('修改定期任务：从现在起算；旧版本、不合格的和停用后立即运行都拒绝', async () => {
  const put = (days: unknown, enabled: boolean, revision: number) => call('PUT', 'schedules/status', { payload: { revision, settings: { days, enabled } } });
  const { body } = await put(7, true, 1);
  expect(body).toMatchObject({ days: 7, revision: 2 });
  expect(Math.round((Date.parse(body.nextRunAt) - Date.now()) / 86_400_000)).toBe(7);
  expect((await put(8, true, 1)).body.message).toContain('已在别处改过');
  for (const [days, message] of [[0, '间隔至少 1 天'], [366, '间隔最多 365 天'], [1.5, '间隔须为整数'], [null, '间隔须为整数']] as const) expect((await put(days, true, 2)).body.message).toBe(message);
  expect((await call('POST', 'schedules/status/run')).status).toBe(200);
  await enqueueScheduled(db, copy.root);
  expect(await db.$count(c.ingestJobs)).toBeGreaterThan(0);
  await put(7, false, 2);
  expect((await call('POST', 'schedules/status/run')).body.message).toContain('已停用');
  expect((await call('POST', 'schedules/nope/run')).body.message).toBe('没有这项定期任务');
});

it.each([['写入抓取结果', 1], ['写入拆解结果', 2]])('%s时进程被强行结束：没有写了一半的内容，任务继续后结果不丢', async (_, nth) => {
  await useModels();
  await enqueueFetch(db, 'US10000001B2');
  const revision = async () => (await db.select().from(schema.libraryState))[0]!.revision;
  const before = await revision();
  // 第几次写入时，在提交以前结束自己
  const child = `
    import { connect } from '@mech-design/server';
    import { runNext } from '@mech-design/wiki-compiler';
    import { Model } from '${REPO}tests/model.ts';
    import { sampleApps, Site } from '${REPO}tests/patent-site.ts';
    import pg from 'pg';
    const [root, nth] = process.argv.slice(1);
    const query = pg.Client.prototype.query;
    let [saved, writes] = [false, 0];
    pg.Client.prototype.query = function (q, ...rest) {
      const text = typeof q === 'string' ? q : q.text;
      if (text === 'begin') saved = false;
      if (text.startsWith('insert into "library_state"')) saved = true;
      if (text === 'commit' && saved && ++writes === Number(nth)) process.kill(process.pid, 'SIGKILL');
      return query.call(this, q, ...rest);
    };
    await runNext({ db: connect().db, root, tools: { fetch: new Site(sampleApps()).fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: new Model().fetch } } });`;
  const doomed = spawn(process.execPath, ['--input-type=module', '-e', child, copy.root, String(nth)], { cwd: `${REPO}packages/server`, env: { ...process.env, DATABASE_URL: url.href }, stdio: ['ignore', 'ignore', 'inherit'] });
  expect(await new Promise((resolve) => { doomed.once('exit', (_code, signal) => resolve(signal)); })).toBe('SIGKILL');
  await vi.waitFor(() => withRecords(db, async () => {}), { timeout: 10_000 });
  expect(await revision()).toBe(before + nth - 1);
  await copy.pull();
  expect(existsSync(copy.path(DIR))).toBe(nth > 1);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  const { patents } = copy.library().families.find((f) => f.record.family_id === FAM)!;
  for (const { record: r } of patents) expect([r.doc_id, r.parse_state, await published(r.doc_id)]).toEqual([r.doc_id, 'elements_done', 'elements_done']);
  expect((await only()).state).toBe('done');
}, 60_000);

it('门户的后台任务进程写记录时，页面也一起更新', async () => {
  await useModels();
  await db.update(c.dataSources).set({ intervalSeconds: 1 });
  await enqueueFetch(db, 'US10000001B2');
  // 进程里的网络请求全部换成假网站和假模型
  const preload = `
    import { Model } from 'file://${REPO}tests/model.ts';
    import { sampleApps, Site } from 'file://${REPO}tests/patent-site.ts';
    const [site, model] = [new Site(sampleApps()), new Model()];
    globalThis.fetch = (url, init) => (String(url).startsWith('https://llm.example.test/') ? model : site).fetch(url, init);`;
  const said: string[] = [];
  let publications = 0;
  const runner = jobRunner({
    script: `${REPO}scripts/jobs.ts`, onPublish: () => { publications += 1; }, say: (_, message) => { said.push(message); },
    env: { ...process.env, DATABASE_URL: url.href, LIBRARY_ROOT: copy.root, PGAPPNAME: 'runner', NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(preload)}` },
  });
  runner.start();
  try {
    await vi.waitFor(async () => expect((await only()).state).toBe('done'), { timeout: 45_000, interval: 200 });
  } finally {
    runner.stop();
    // 进程结束后，数据库过一会儿才断开它的连接、放开锁
    await vi.waitUntil(async () => !(await db.execute(sql`select 1 from pg_stat_activity where application_name = 'runner' and datname = current_database()`)).rowCount, { timeout: 10_000, interval: 50 });
  }
  expect([said, publications > 0, await published('US16000001')]).toEqual([[], true, 'elements_done']);
  expect(await wikiBody(db, `source/${FAM}`)).toContain('已拆解');
}, 60_000);
