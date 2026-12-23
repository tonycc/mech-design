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
  app = buildApp({ db });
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
const list = async () => (await app.inject({ url: '/api/data-sources' })).json<Source[]>();
const send = async (method: 'POST' | 'PUT', path: string, payload: object) => {
  const r = await app.inject({ method, url: `/api/data-sources${path}`, payload });
  return { status: r.statusCode, body: r.json<Source & { message?: string }>() };
};

it('客户数据库不建采集环境的表', async () => {
  expect([customerHasTable, await hasTable()]).toEqual([false, true]);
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
  await send('PUT', `/${body.id}`, { ...good, name: '流程', intervalSeconds: 9, state: 'to_confirm' });
  expect((await list()).find((s) => s.id === body.id)).toMatchObject({ intervalSeconds: 9, state: 'to_confirm' });
  await expect(requireFetchSource(db, body.id)).rejects.toThrow('待确认');
  await send('PUT', `/${body.id}`, { ...good, name: '流程', state: 'disabled' });
  await expect(requireFetchSource(db, body.id)).rejects.toThrow('已停用');
  await send('PUT', `/${body.id}`, { ...good, name: '流程', uses: ['search'] });
  await expect(requireFetchSource(db, body.id)).rejects.toThrow('不含抓取');
  await expect(requireFetchSource(db, 999_999)).rejects.toThrow('没有这个数据源');
});
it('重名、内容不合格、编号不存在时不保存，并说明原因', async () => {
  const { body } = await send('POST', '', { ...good, name: '重名' });
  const before = await list();
  expect(await send('POST', '', { ...good, name: ' 重名 ' })).toMatchObject({ status: 400, body: { message: '已有名为“重名”的数据源，请换一个名称' } });
  expect(await send('PUT', `/${body.id}`, { ...good, name: 'Google Patents' })).toMatchObject({ status: 400 });
  expect(await send('PUT', `/${body.id}`, { ...good, uses: [] })).toMatchObject({ status: 400, body: { message: '至少选一项用途' } });
  expect((await send('PUT', '/999999', { ...good, name: '不存在' })).status).toBe(404);
  expect((await send('PUT', '/99999999999', good)).status).toBe(400);
  expect((await send('PUT', '/x', good)).status).toBe(400);
  expect(await list()).toEqual(before);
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
    expect((await call('PUT', `/${id}`, input)).json<Source>().keyReady).toBe(true);
    await requireFetchSource(db, id);
    await call('GET', '');
    // 误把密钥填进各个字段，也不能原样带出来
    expect((await call('PUT', `/${id}`, { ...input, keyVariable: secret })).statusCode).toBe(400);
    expect((await call('PUT', `/${id}`, { ...input, url: `https://example.test/?key=${secret}` })).statusCode).toBe(400);
    expect((await call('PUT', '/999999', input)).statusCode).toBe(404);
    await db.execute(sql`alter table data_sources rename to data_sources_away`);
    try {
      expect((await call('PUT', `/${id}`, input)).json().message).toContain('保存失败');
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
