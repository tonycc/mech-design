import { randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type Api, buildApp, callModel, connect, type Db, hasPgroonga, migrateAll, newSecret, requireStepModel } from '@mech-design/server';
import { MODEL_STEPS } from '@mech-design/shared';
import { signedIn } from '../login.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
const SECRET = newSecret();
const KEY = 'test-key-0123456789abcdef';
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof signedIn>;
let provider: Server;
let base: string;
let calls: { path: string; headers: IncomingHttpHeaders }[];
let redirect: string | undefined;

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !(await hasPgroonga(admin.db)), collection: true });
  app = signedIn(buildApp({ db, collection: true, modelSecret: SECRET }), db);
  // 模拟三种接口的服务
  provider = createServer((q, s) => {
    q.resume();
    calls.push({ path: q.url!, headers: q.headers });
    if (redirect) return void s.writeHead(307, { location: redirect }).end();
    const body = /\/models(\?|$)/.test(q.url!) ? { data: [{ id: 'model-b' }, { id: 'model-a' }], models: [{ name: 'models/model-a' }] }
      : q.url!.endsWith('/chat/completions') ? { choices: [{ finish_reason: 'stop', message: { content: '正常' } }] }
      : q.url!.endsWith('/messages') ? { stop_reason: 'end_turn', content: [{ type: 'text', text: '正常' }] }
      : q.url!.endsWith(':generateContent') ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '正常' }] } }] } : null;
    s.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve) => { provider.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
});
afterAll(async () => {
  provider?.close();
  await app?.close();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});
beforeEach(() => { calls = []; redirect = undefined; });
afterEach(async () => { await db.execute(sql`delete from model_settings`); });

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const send = async (method: Method, path: string, payload?: object, on = app) => {
  const r = await on.inject({ method, url: `/api/${path}`, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, raw: r.body, body: r.json<Api['models']['models'][number] & { message?: string }>() };
};
const list = async () => (await app.inject({ url: '/api/models' })).json<Api['models']>();
const settings = (change: object = {}) => ({ name: '模型甲', api: 'openai', url: base, model: 'model-a', ...change });
const trial = (change: object = {}, key = KEY) => {
  const { name: _, ...rest } = settings(change);
  return { ...rest, ...(key ? { key } : {}) };
};
/** 先测试再新增；测试的那次调用不计入 calls */
const add = async (change: object = {}, key = KEY) => {
  const before = calls.length;
  expect((await send('POST', 'model-trials', trial(change, key))).status).toBe(200);
  calls.splice(before);
  return (await send('POST', 'models', { settings: settings(change), ...(key ? { key } : {}) })).body;
};

it('没有采集功能的门户不开放大模型', async () => {
  const customer = signedIn(buildApp({ db }), db);
  try {
    for (const [method, path, body] of [['GET', 'models'], ['POST', 'models', { settings: settings() }], ['POST', 'model-ids', {}], ['POST', 'model-trials', trial()], ['PUT', 'models/1', {}], ['DELETE', 'models/1', { revision: 1 }], ['POST', 'models/1/test', { revision: 1 }], ['PUT', 'model-steps/split', { modelId: null }]] as [Method, string, object?][]) {
      expect((await send(method, path, body, customer)).status).toBe(404);
    }
  } finally {
    await customer.close();
  }
});
it('新增后密钥加密保存，接口的返回里没有密钥和密文', async () => {
  await send('POST', 'model-trials', trial());
  const made = await send('POST', 'models', { settings: settings(), key: KEY });
  expect(made.body).toEqual({ id: expect.any(Number), ...settings(), revision: 1, key: 'saved' });
  const { rows } = await db.execute<{ sealed_key: string }>(sql`select * from model_settings`);
  expect(JSON.stringify(rows)).not.toContain(KEY);
  const shown = (await app.inject({ url: '/api/models' })).body;
  for (const secret of [KEY, rows[0]!.sealed_key, SECRET]) expect(made.raw + shown).not.toContain(secret);
});
it.each([['openai', '/chat/completions', 'authorization', `Bearer ${KEY}`], ['anthropic', '/v1/messages', 'x-api-key', KEY], ['gemini', '/v1beta/models/model-a:generateContent', 'x-goog-api-key', KEY]])('%s 接口真正调用一次', async (api, path, header, value) => {
  const m = await add({ api });
  expect((await send('POST', `models/${m.id}/test`, { revision: m.revision })).status).toBe(200);
  expect(calls).toEqual([{ path, headers: expect.objectContaining({ [header]: value }) }]);
});
it('调用失败时写明原因；对方要求转向时不跟随，密钥不会发到别处；日志里也没有密钥', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const m = await add();
    redirect = `${base}/elsewhere`;
    const r = await send('POST', `models/${m.id}/test`, { revision: 1 });
    expect([r.status, r.body.message]).toEqual([400, expect.stringContaining('没有跟随')]);
    expect(calls).toHaveLength(1);
    expect((await send('POST', 'model-trials', trial({ url: 'http://127.0.0.1:9' }))).body.message).toContain('连不上');
    expect(JSON.stringify(log.mock.calls)).not.toContain(KEY);
  } finally {
    log.mockRestore();
  }
});
it('修改时不填密钥就用已保存的取列表和测试；换了地址或接口须重新填写，旧密钥不会发到新地址', async () => {
  const m = await add();
  const kept = { ...trial({ model: 'model-b' }, ''), id: m.id };
  const { model: _, ...source } = kept;
  expect((await send('POST', 'model-ids', source)).status).toBe(200);
  expect((await send('POST', 'model-trials', kept)).status).toBe(200);
  expect(calls.map((c) => c.headers.authorization)).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`]);
  const second = await send('PUT', `models/${m.id}`, { revision: 1, settings: settings({ model: 'model-b' }) });
  expect(second.body).toMatchObject({ model: 'model-b', key: 'saved', revision: 2 });
  calls = [];
  for (const change of [{ url: `${base}/other` }, { api: 'gemini' }]) {
    const tries = [send('POST', 'model-ids', { ...source, ...change }), send('POST', 'model-trials', { ...kept, ...change }), send('PUT', `models/${m.id}`, { revision: 2, settings: settings(change) })];
    for (const r of await Promise.all(tries)) expect(r.body.message).toContain('须重新填写密钥');
  }
  expect(calls).toEqual([]);
  expect((await list()).models[0]).toMatchObject({ url: base, api: 'openai', revision: 2 });
  await send('POST', 'model-trials', { ...trial({ api: 'gemini' }, 'another-key'), id: m.id });
  expect((await send('PUT', `models/${m.id}`, { revision: 2, settings: settings({ api: 'gemini' }), key: 'another-key' })).status).toBe(200);
  await send('POST', `models/${m.id}/test`, { revision: 3 });
  expect(calls.map((c) => c.headers['x-goog-api-key'])).toEqual(['another-key', 'another-key']);
  expect((await send('POST', 'model-trials', { ...kept, id: 999_999 })).body.message).toContain('没有这个大模型');
});
it('修改时只改名称的不用测试，改了模型或密钥的须先测试', async () => {
  const m = await add({}, 'edit-only-key');
  const put = (revision: number, change: object, key?: string) => send('PUT', `models/${m.id}`, { revision, settings: settings(change), ...(key ? { key } : {}) });
  expect((await put(1, { model: 'model-b' })).body.message).toContain('请先测试');
  expect((await put(1, {}, 'edit-new-key')).body.message).toContain('请先测试');
  expect((await put(1, { name: '新名称' })).body).toMatchObject({ name: '新名称', revision: 2 });
  expect(calls).toEqual([]);
});
it('重名、别处已改过、编号不存在、内容不合格时不保存，并说明原因', async () => {
  const m = await add();
  const before = await list();
  expect((await send('POST', 'models', { settings: settings(), key: KEY })).body.message).toBe('已有名为“模型甲”的大模型');
  expect((await send('PUT', `models/${m.id}`, { revision: 9, settings: settings() })).body.message).toContain('已在别处改过');
  expect((await send('DELETE', `models/${m.id}`, { revision: 9 })).body.message).toContain('已在别处改过');
  expect((await send('POST', `models/${m.id}/test`, { revision: 9 })).body.message).toContain('已在别处改过');
  for (const [method, path, body] of [['PUT', 'models/999999', { revision: 1, settings: settings() }], ['DELETE', 'models/999999', { revision: 1 }], ['POST', 'models/999999/test', { revision: 1 }]] as [Method, string, object][]) expect((await send(method, path, body)).status).toBe(404);
  const bad = await send('POST', 'models', { settings: settings({ name: '乙' }), key: 'bad\nkey-value' });
  expect([bad.status, bad.raw.includes('key-value')]).toEqual([400, false]);
  expect((await send('PUT', 'model-steps/split', { modelId: 999_999 })).body.message).toContain('没有这个大模型');
  expect((await send('PUT', 'model-steps/other', { modelId: null })).body.message).toBe('没有这个步骤');
  expect(await list()).toEqual(before);
  expect(calls).toEqual([]);
});
it('没有测试通过的不能新增；测试后改了接口、地址、模型或密钥，须重新测试', async () => {
  const fresh = 'never-tried-key';
  const create = async (change: object = {}, key = fresh) => (await send('POST', 'models', { settings: settings(change), key })).body.message;
  expect(await create()).toContain('请先测试');
  redirect = `${base}/elsewhere`;
  expect((await send('POST', 'model-trials', trial({}, fresh))).status).toBe(400);
  expect(await create()).toContain('请先测试');
  redirect = undefined;
  expect((await send('POST', 'model-trials', trial({}, fresh))).status).toBe(200);
  for (const change of [{ api: 'gemini' }, { url: `${base}/v1` }, { model: 'model-b' }]) expect(await create(change)).toContain('请先测试');
  expect(await create({}, 'another-key')).toContain('请先测试');
  expect((await list()).models).toEqual([]);
  // 名称不影响调用，末尾的斜杠不算改动
  expect(await create({ name: '换个名称', url: `${base}/` })).toBeUndefined();
});
it('重测没有通过的，以前的测试结果作废；已保存的仍可只改名称', async () => {
  const key = 'expiring-key';
  const m = await add({}, key);
  redirect = `${base}/elsewhere`;
  expect((await send('POST', 'model-trials', trial({}, key))).status).toBe(400);
  expect((await send('POST', 'models', { settings: settings({ name: '乙' }), key })).body.message).toContain('请先测试');
  expect((await send('PUT', `models/${m.id}`, { revision: 1, settings: settings({ name: '丙' }) })).body.name).toBe('丙');
});
it.each([['openai', '/models', ['model-a', 'model-b']], ['anthropic', '/v1/models?limit=1000', ['model-a', 'model-b']], ['gemini', '/v1beta/models?pageSize=1000', ['model-a']]])('%s 接口按所填的地址和密钥取模型列表', async (api, path, ids) => {
  const r = await app.inject({ method: 'POST', url: '/api/model-ids', payload: { api, url: base, key: KEY } });
  expect([r.statusCode, r.json(), calls.map((c) => c.path)]).toEqual([200, { ids, partial: false }, [path]]);
});
it('别的网站能直接提交的格式不会写入，也不会触发调用', async () => {
  const m = await add();
  const before = await list();
  for (const [path, body] of [['models', JSON.stringify({ settings: settings({ name: '乙' }) })], [`models/${m.id}/test`, JSON.stringify({ revision: 1 })], [`models/${m.id}/test`, ''], ['model-ids', JSON.stringify({ api: 'openai', url: base })], ['model-trials', JSON.stringify(trial())]] as const) {
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined]) {
      const r = await app.inject({ method: 'POST', url: `/api/${path}`, headers: type ? { 'content-type': type } : {}, payload: body });
      expect(r.statusCode).toBeGreaterThanOrEqual(400);
    }
  }
  expect(await list()).toEqual(before);
  expect(calls).toEqual([]);
});
it('各步骤分别选模型，换模型后按新的调用；没有设置的停下并说明；删除模型后变为未设置', async () => {
  const [a, b] = [await add(), await add({ name: '模型乙', api: 'anthropic', model: 'model-b' })];
  expect(Object.keys((await list()).steps)).toEqual(MODEL_STEPS);
  await expect(requireStepModel(db, 'split', SECRET)).rejects.toThrow('“拆解技术特征”还没有设置大模型');
  for (const [m, path] of [[a, '/chat/completions'], [b, '/v1/messages']] as const) {
    expect((await send('PUT', 'model-steps/split', { modelId: m.id })).status).toBe(200);
    expect(await callModel(await requireStepModel(db, 'split', SECRET), { prompt: 'x' })).toBe('正常');
    expect(calls.at(-1)!.path).toBe(path);
  }
  expect((await list()).steps).toMatchObject({ split: b.id, review: null });
  expect((await send('DELETE', `models/${b.id}`, { revision: 1 })).status).toBe(200);
  expect((await list()).steps.split).toBeNull();
  await expect(requireStepModel(db, 'split', SECRET)).rejects.toThrow('还没有设置大模型');
});
it('主密钥丢失或换过时，页面仍能打开，标明须重新填写，不拿错的密钥去调用', async () => {
  const m = await add();
  await send('PUT', 'model-steps/split', { modelId: m.id });
  for (const modelSecret of [undefined, newSecret()]) {
    const other = signedIn(buildApp({ db, collection: true, modelSecret }), db);
    try {
      expect((await other.inject({ url: '/api/models' })).json<Api['models']>().models[0]!.key).toBe('unreadable');
      expect((await send('POST', `models/${m.id}/test`, { revision: 1 }, other)).body.message).toContain('密钥无法读取');
      await expect(requireStepModel(db, 'split', modelSecret)).rejects.toThrow('密钥无法读取');
      const tried = await send('POST', 'model-trials', trial(), other);
      expect(tried.status).toBe(modelSecret ? 200 : 400);
      if (!modelSecret) expect(tried.body.message).toContain('MODEL_KEY_SECRET');
      expect((await send('POST', 'models', { settings: settings({ name: '新增' }), key: KEY }, other)).status).toBe(modelSecret ? 200 : 400);
    } finally {
      await other.close();
    }
  }
  // 只有主密钥正常时的那次测试
  expect(calls).toHaveLength(1);
});
it('不用密钥的内部模型也能用', async () => {
  const m = await add({}, '');
  expect(m.key).toBe('none');
  expect((await send('POST', `models/${m.id}/test`, { revision: 1 })).status).toBe(200);
  expect(calls[0]!.headers.authorization).toBeUndefined();
});
