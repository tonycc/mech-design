import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Api, buildApp, connect, type Db, hasPgroonga, migrateAll, requireFetchSource } from '@mech-design/server';
import { readLibrary, replaceLibrary } from '@mech-design/wiki-compiler';
import { DEMO, REPO } from '../library.ts';
import { signedIn } from '../login.ts';

type Source = Api['dataSources'][number];
const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof signedIn>;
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
  await replaceLibrary(db, readLibrary(DEMO));
  app = signedIn(buildApp({ db, collection: true }), db);
});
afterAll(async () => {
  await app?.close();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const good = { intervalSeconds: 5, retries: 3, state: 'enabled' };
const list = async () => (await app.inject({ url: '/api/data-sources' })).json<Source[]>();
const put = async (id: number | string, payload: object) => {
  const r = await app.inject({ method: 'PUT', url: `/api/data-sources/${id}`, payload });
  return { status: r.statusCode, body: r.json<Source & { message?: string }>() };
};
/** 按最新版本修改 */
const change = async (id: number, settings: object) => put(id, { revision: (await list()).find((s) => s.id === id)?.revision ?? 1, settings });

it('没有采集功能时不建采集用的表，门户也不开放数据源', async () => {
  expect([customerHasTable, await hasTable()]).toEqual([false, true]);
  const customer = signedIn(buildApp({ db }), db);
  try {
    expect((await customer.inject({ url: '/api/catalog' })).json<Api['catalog']>().collection).toBe(false);
    for (const [method, path] of [['GET', ''], ['PUT', '/1']] as const) {
      expect((await customer.inject({ method, url: `/api/data-sources${path}`, ...(method === 'GET' ? {} : { payload: { revision: 1, settings: good } }) })).statusCode).toBe(404);
    }
  } finally {
    await customer.close();
  }
  expect((await app.inject({ url: '/api/catalog' })).json<Api['catalog']>().collection).toBe(true);
});
it('只有 Google Patents 一个数据源，不能新增', async () => {
  expect(await list()).toEqual([{ id: 1, name: 'Google Patents', url: 'https://patents.google.com', ...good, revision: 1 }]);
  expect((await app.inject({ method: 'POST', url: '/api/data-sources', payload: good })).statusCode).toBe(404);
});
it('修改和停用后立即生效；停用的不能抓取', async () => {
  expect((await change(1, { ...good, intervalSeconds: 9, retries: 0 })).status).toBe(200);
  expect(await requireFetchSource(db, 1)).toMatchObject({ intervalSeconds: 9, retries: 0 });
  await change(1, { ...good, state: 'disabled' });
  await expect(requireFetchSource(db, 1)).rejects.toThrow('已停用');
  await expect(requireFetchSource(db, 999_999)).rejects.toThrow('没有这个数据源');
  await change(1, good);
});
it('内容不合格、编号不存在时不保存，并说明原因', async () => {
  const before = await list();
  expect(await change(1, { ...good, intervalSeconds: 0 })).toMatchObject({ status: 400, body: { message: '间隔至少 1 秒' } });
  expect((await change(999_999, good)).status).toBe(404);
  expect((await put('99999999999', { revision: 1, settings: good })).status).toBe(400);
  expect((await put('x', { revision: 1, settings: good })).status).toBe(400);
  expect(await list()).toEqual(before);
});
it('打开弹窗后别处已改过，保存时报错，不会把停用的改回启用', async () => {
  const { revision } = (await list())[0]!;
  expect((await change(1, { ...good, state: 'disabled' })).body.revision).toBe(revision + 1);
  expect(await put(1, { revision, settings: good })).toMatchObject({ status: 400, body: { message: '“Google Patents”已在别处改过，没有保存。请关闭后重新打开再改' } });
  expect((await list())[0]).toMatchObject({ state: 'disabled' });
  await change(1, good);
});
it('别的网站能直接提交的格式不会写入', async () => {
  const before = await list();
  for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
    const r = await app.inject({ method: 'PUT', url: '/api/data-sources/1', headers: { 'content-type': type }, payload: JSON.stringify({ revision: before[0]!.revision, settings: { ...good, retries: 1 } }) });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
  }
  expect(await list()).toEqual(before);
});
it.each([
  ['interval_seconds', 0, 'data_source_limits_valid'],
  ['retries', 11, 'data_source_limits_valid'],
  ['state', 'to_confirm', 'data_source_state_valid'],
])('绕过页面直接写库，%s 不合格也存不进去', async (column, value, constraint) => {
  await expect(db.execute(sql`update data_sources set ${sql.identifier(column)} = ${value}`)).rejects.toMatchObject({ cause: { constraint } });
});
/** 在单独的 schema 里建旧表，执行 before 后升级，返回剩下的数据源 */
const upgrade = async (before: SQL) => {
  const dir = join(REPO, 'packages/server/migrations/collection');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const latest = files.findIndex((f) => f.startsWith('0004_'));
  return db.transaction(async (tx) => {
    const run = async (names: string[]) => { for (const f of names) await tx.execute(sql.raw(readFileSync(join(dir, f), 'utf8').replaceAll('"public".', '"old".'))); };
    await tx.execute(sql`create schema old`);
    await tx.execute(sql`set local search_path to old`);
    await run(files.slice(0, latest));
    await tx.execute(before);
    await run([files[latest]!]);
    const { rows } = await tx.execute(sql`select name, url, interval_seconds, retries, state from data_sources order by id`);
    await tx.execute(sql`drop schema old cascade`);
    return rows;
  });
};
const google = { name: 'Google Patents', url: 'https://patents.google.com', interval_seconds: 5, retries: 3, state: 'enabled' };

it('从旧表升级：用不上的删除；取过原件的保留并停用，待确认的不会变成启用', async () => {
  expect(await upgrade(sql.raw(`
    insert into data_sources (name, kind, region, url, uses, method, interval_seconds, retries, state) values
      ('待确认的专利站', 'patent', '', 'https://a.example.test', '["fetch"]', 'by_number', 7, 1, 'to_confirm'),
      ('启用的论文站', 'paper', '', 'https://b.example.test', '["fetch"]', 'by_number', 5, 3, 'enabled'),
      ('启用的接口', 'patent', '', 'https://c.example.test', '["fetch"]', 'api', 5, 3, 'enabled'),
      ('取过原件的', 'patent', '', 'https://d.example.test', '["check"]', 'upload', null, null, 'enabled');
    insert into raw_files (path, publication, language, source_id, url, sha256, content_hash) select 'x', 'x', 'en', id, 'x', 'x', 'x' from data_sources where name = '取过原件的'`))).toEqual([
    google,
    { name: '待确认的专利站', url: 'https://a.example.test', interval_seconds: 7, retries: 1, state: 'disabled' },
    { name: '取过原件的', url: 'https://d.example.test', interval_seconds: 5, retries: 3, state: 'disabled' },
  ]);
});
it.each([
  ['地址', `url = 'https://wrong.example.test', interval_seconds = 9`, { interval_seconds: 9 }],
  ['获取方式', `method = 'api', key_variable = 'SOURCE_KEY_X'`, { state: 'disabled' }],
  ['用途', `uses = '["search"]', method = 'import_list', interval_seconds = null, retries = null`, { state: 'disabled' }],
  ['启停', `state = 'disabled'`, { state: 'disabled' }],
])('从旧表升级：改过 Google Patents 的%s，仍保留并恢复成能抓取的设置', async (_, change, expected) => {
  expect(await upgrade(sql.raw(`update data_sources set ${change} where id = 1`))).toEqual([{ ...google, ...expected }]);
});
it('重新导入知识、重新启动后，数据源不变', async () => {
  const before = await list();
  await replaceLibrary(db, readLibrary(DEMO));
  await migrateAll(db, { withoutSearch, collection: true });
  expect(await list()).toEqual(before);
});
