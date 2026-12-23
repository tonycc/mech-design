import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { type Api, buildApp, connect, type Db, hasPgroonga, migrateAll, requireFetchSource } from '@mech-design/server';
import { importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { DEMO } from '../library.ts';

type Source = Api['dataSources'][number];
const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let withoutSearch: boolean;
let customerHasTable: boolean;

const hasTable = async () => (await db.execute<{ t: string | null }>(sql`select to_regclass('data_sources')::text as t`)).rows[0]!.t !== null;

beforeAll(async () => {
  withoutSearch = !(await hasPgroonga(admin.db));
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch });
  customerHasTable = await hasTable();
  await migrateAll(db, { withoutSearch, collection: true });
  await importLibrary(db, readLibrary(DEMO));
  app = buildApp({ db, collection: true });
});
afterAll(async () => {
  await app?.close();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const good = {
  name: '示例库', kind: 'patent', region: '各国', url: 'https://example.test', uses: ['fetch'], method: 'by_number',
  intervalSeconds: 5, retries: 3, keyVariable: null, state: 'enabled',
};
/** 按最新版本修改 */
const change = async (id: number, source: object) => send('PUT', `/${id}`, { revision: (await list()).find((s) => s.id === id)?.revision ?? 1, source });
const list = async () => (await app.inject({ url: '/api/data-sources' })).json<Source[]>();
const send = async (method: 'POST' | 'PUT', path: string, payload: object) => {
  const r = await app.inject({ method, url: `/api/data-sources${path}`, payload });
  return { status: r.statusCode, body: r.json<Source & { message?: string }>() };
};

it('客户数据库不建采集环境的表，门户也不开放数据源', async () => {
  expect([customerHasTable, await hasTable()]).toEqual([false, true]);
  const customer = buildApp({ db });
  try {
    expect((await customer.inject({ url: '/api/catalog' })).json<Api['catalog']>().collection).toBe(false);
    for (const [method, path] of [['GET', ''], ['POST', ''], ['PUT', '/1']] as const) {
      expect((await customer.inject({ method, url: `/api/data-sources${path}`, ...(method === 'GET' ? {} : { payload: good }) })).statusCode).toBe(404);
    }
  } finally {
    await customer.close();
  }
  expect((await app.inject({ url: '/api/catalog' })).json<Api['catalog']>().collection).toBe(true);
});
it('初始清单里官方库都是待确认，只有一个能抓取', async () => {
  const all = await list();
  expect(all).toHaveLength(9);
  expect(all.filter((s) => s.uses.includes('register')).every((s) => s.state === 'to_confirm')).toBe(true);
  expect(all.filter((s) => s.state === 'enabled' && s.uses.includes('fetch')).map((s) => s.name)).toEqual(['Google Patents']);
});
it('新增、修改、停用后立即生效；停用和待确认的不能抓取', async () => {
  const { status, body } = await send('POST', '', { ...good, name: '流程' });
  expect(status).toBe(200);
  expect(await requireFetchSource(db, body.id)).toMatchObject({ intervalSeconds: 5, retries: 3 });
  await change(body.id, { ...good, name: '流程', intervalSeconds: 9, state: 'to_confirm' });
  expect((await list()).find((s) => s.id === body.id)).toMatchObject({ intervalSeconds: 9, state: 'to_confirm' });
  await expect(requireFetchSource(db, body.id)).rejects.toThrow('待确认');
  await change(body.id, { ...good, name: '流程', state: 'disabled' });
  await expect(requireFetchSource(db, body.id)).rejects.toThrow('已停用');
  await change(body.id, { ...good, name: '流程', uses: ['search'] });
  await expect(requireFetchSource(db, body.id)).rejects.toThrow('不含抓取');
  await expect(requireFetchSource(db, 999_999)).rejects.toThrow('没有这个数据源');
});
it('重名、内容不合格、编号不存在时不保存，并说明原因', async () => {
  const { body } = await send('POST', '', { ...good, name: '重名' });
  const before = await list();
  expect(await send('POST', '', { ...good, name: ' 重名 ' })).toMatchObject({ status: 400, body: { message: '已有名为“重名”的数据源，请换一个名称' } });
  expect(await change(body.id, { ...good, name: 'Google Patents' })).toMatchObject({ status: 400 });
  expect(await change(body.id, { ...good, uses: [] })).toMatchObject({ status: 400, body: { message: '至少选一项用途' } });
  expect((await change(999_999, { ...good, name: '不存在' })).status).toBe(404);
  expect((await send('PUT', '/99999999999', { revision: 1, source: good })).status).toBe(400);
  expect((await send('PUT', '/x', { revision: 1, source: good })).status).toBe(400);
  expect(await list()).toEqual(before);
});
it('打开弹窗后别处已改过，保存时报错，不会把停用的改回启用', async () => {
  const { body } = await send('POST', '', { ...good, name: '两处修改' });
  expect((await change(body.id, { ...good, name: '两处修改', state: 'disabled' })).body.revision).toBe(body.revision + 1);
  const stale = await send('PUT', `/${body.id}`, { revision: body.revision, source: { ...good, name: '旧弹窗改名' } });
  expect(stale).toMatchObject({ status: 400, body: { message: '“两处修改”已在别处改过，没有保存。请关闭后重新打开再改' } });
  expect((await list()).find((s) => s.id === body.id)).toMatchObject({ name: '两处修改', state: 'disabled' });
});
it('名称含控制字符时说明原因，不是保存失败', async () => {
  expect(await send('POST', '', { ...good, name: 'a\u0000b' })).toMatchObject({ status: 400, body: { message: '名称里有不能保存的控制字符' } });
});
it('别的网站能直接提交的格式不会写入', async () => {
  const before = await list();
  for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
    const r = await app.inject({ method: 'POST', url: '/api/data-sources', headers: { 'content-type': type }, payload: JSON.stringify({ ...good, name: '外站' }) });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
  }
  expect(await list()).toEqual(before);
});
it('绕过页面直接写库，缺间隔的抓取来源也存不进去', async () => {
  await expect(db.execute(sql`insert into data_sources (name, kind, region, url, uses, method, state) values ('x', 'patent', '', 'https://example.test', '["fetch"]', 'by_number', 'enabled')`)).rejects.toThrow();
});
it.each([
  ['kind', 'x', 'data_source_kind_valid'],
  ['method', 'x', 'data_source_method_valid'],
  ['state', 'x', 'data_source_state_valid'],
  ['key_variable', 'DB_PASSWORD', 'data_source_key_is_variable_name'],
])('绕过页面直接写库，%s 不合格也存不进去', async (column, value, constraint) => {
  await expect(db.execute(sql`update data_sources set ${sql.identifier(column)} = ${value} where id = 2`)).rejects.toMatchObject({ cause: { constraint } });
});
it('密钥不出现在接口返回和日志里，包括出错时', async () => {
  const secret = `test-${randomBytes(12).toString('hex')}`;
  const seen: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...args) => { seen.push(args.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)} ${String(a.cause)}` : String(a))).join(' ')); }));
  const call = async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => {
    const r = await app.inject({ method, url: `/api/data-sources${path}`, ...(payload ? { payload } : {}) });
    seen.push(r.body, JSON.stringify(r.headers));
    return r;
  };
  const input = { ...good, name: '接口', method: 'api', keyVariable: 'SOURCE_KEY_TEST' };
  try {
    const { id, keyReady } = (await call('POST', '', input)).json<Source>();
    expect(keyReady).toBe(false);
    await expect(requireFetchSource(db, id)).rejects.toThrow('没有设置密钥变量 SOURCE_KEY_TEST');
    vi.stubEnv('SOURCE_KEY_TEST', secret);
    expect((await call('PUT', `/${id}`, { revision: 1, source: input })).json<Source>().keyReady).toBe(true);
    await requireFetchSource(db, id);
    await call('GET', '');
    // 误把密钥填进各个字段，也不能原样带出来
    expect((await call('PUT', `/${id}`, { revision: 2, source: { ...input, keyVariable: secret } })).statusCode).toBe(400);
    expect((await call('PUT', `/${id}`, { revision: 2, source: { ...input, url: `https://example.test/?key=${secret}` } })).statusCode).toBe(400);
    expect((await call('PUT', '/999999', { revision: 1, source: input })).statusCode).toBe(404);
    await db.execute(sql`alter table data_sources rename to data_sources_away`);
    try {
      expect((await call('PUT', `/${id}`, { revision: 2, source: input })).json().message).toContain('保存失败');
      expect((await call('GET', '')).json().message).toContain('读取失败');
    } finally {
      await db.execute(sql`alter table data_sources_away rename to data_sources`);
    }
  } finally {
    spies.forEach((s) => s.mockRestore());
    vi.unstubAllEnvs();
  }
  expect(seen.length).toBeGreaterThan(8);
  expect(seen.join('\n')).not.toContain(secret);
});
it('重新导入知识、重新启动后，数据源不变', async () => {
  const before = await list();
  await importLibrary(db, readLibrary(DEMO));
  await migrateAll(db, { withoutSearch, collection: true });
  expect(await list()).toEqual(before);
});
