import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildApp, changePassword, connect, createAccount, type Db, describeError, ensureFirstAccount, hasPgroonga, logIn, migrateAll, resetDemoAccounts, resetPassword, resetPasswordLocally, schema, type Session, setAccountEnabled,
} from '@mech-design/server';
import { ROLES, type Role } from '@mech-design/shared';
import { readLibrary, replaceLibrary } from '@mech-design/wiki-compiler';
import { hashPassword } from '../../packages/server/src/db/password.ts';
import { DEMO, REPO } from '../library.ts';

const admin = connect();
const search = await hasPgroonga(admin.db);
const { users, userSessions } = schema;
const databases: string[] = [];
const closers: (() => Promise<void>)[] = [];
async function newDatabase(): Promise<Db> {
  const name = `mech_test_${randomBytes(4).toString('hex')}`;
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  databases.push(name);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  const { db, close } = connect(url.href);
  closers.push(close);
  return db;
}

let db: Db;
let app: ReturnType<typeof buildApp>;
const webRoot = mkdtempSync(join(tmpdir(), 'mech-web-'));
const refuse = () => Promise.reject(new Error('不应调用'));
/** 打开全部可选功能，免得漏掉路由 */
const fullApp = (on: Db) => buildApp({
  db: on, webRoot, collection: true, runsJobs: true, resolveTerm: refuse, reviewer: { markReviewed: refuse, splitAgain: refuse, confirmKinds: refuse, markKnowledgeReviewed: refuse, editConclusion: refuse, dropConclusion: refuse }, uploadFile: refuse, importPatentList: refuse, createManualKnowledge: refuse, correctKnowledge: refuse, setup: true, publisher: { approve: refuse, publish: refuse, withdraw: refuse, registerCoverage: refuse, registerCheck: refuse}, modelSecret: undefined,
});

beforeAll(async () => {
  writeFileSync(join(webRoot, 'index.html'), '<p>页面</p>');
  db = await newDatabase();
  await migrateAll(db, { withoutSearch: !search, collection: true });
  await replaceLibrary(db, readLibrary(DEMO));
  app = fullApp(db);
});
afterAll(async () => {
  await app?.close();
  for (const close of closers) await close();
  for (const name of databases) await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
  rmSync(webRoot, { recursive: true, force: true });
});

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
/** 一个浏览器：记住自己的 cookie */
function browser(on = app, remoteAddress = '127.0.0.1') {
  let cookie = '';
  const call = async (method: Method, path: string, payload?: object, headers: Record<string, string> = {}) => {
    const r = await on.inject({ method, url: `/api/${path}`, remoteAddress, headers: { ...headers, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });
    const set = r.headers['set-cookie'];
    if (set) cookie = String(set).split(';')[0]!;
    return { status: r.statusCode, body: r.json(), setCookie: set ? String(set) : null };
  };
  return { call, logIn: (username: string, password: string) => call('POST', 'login', { username, password }), cookie: () => cookie };
}

const PASSWORD = { platform_lead: 'lead-password', rd_lead: 'rd-password', engineer: 'eng-password' };
const hashes = Object.fromEntries(await Promise.all(ROLES.map(async (role) => [role, await hashPassword(PASSWORD[role])]))) as Record<Role, string>;
let ids: Record<Role, number>;
const as = async (role: Role) => {
  const b = browser();
  expect((await b.logIn(role.replace('_', '-'), PASSWORD[role])).status).toBe(200);
  return b;
};
/** 每个用例都从三种角色各一个账号开始 */
beforeEach(async () => {
  await app.close();
  app = fullApp(db); // 登录失败的次数记在内存里
  await db.delete(users);
  const all = await db.insert(users).values(ROLES.map((role) => ({ username: role.replace('_', '-'), displayName: `示例${role}`, role, passwordHash: hashes[role] }))).returning();
  ids = Object.fromEntries(all.map((u) => [u.role, u.id])) as typeof ids;
});

const ALL = [...ROLES];
const LEAD: Role[] = ['platform_lead'];
/** 每条接口归谁用，与程序里的声明分开写，两边要对得上 */
const EXPECTED: Record<string, readonly Role[] | 'public' | 'token'> = {
  'POST /api/login': 'public',
  'GET /api/setup': 'public',
  'POST /api/setup/code': 'public',
  'POST /api/setup/account': 'public',
  'PUT /api/setup/finish': ['platform_lead'],
  'GET /api/session': ALL, 'POST /api/logout': ALL, 'PUT /api/session/password': ALL,
  'GET /api/catalog': ALL, 'GET /api/knowledge': ALL, 'GET /api/slot': ALL, 'GET /api/structures/:id': ALL, 'GET /api/patents': ALL, 'GET /api/patents/expired': ALL,
  'GET /api/patents/:id': ALL, 'GET /api/patents/:id/original': ALL, 'GET /api/families/:id': ALL, 'GET /api/status': ALL, 'GET /api/search': ALL, 'GET /api/failures': ALL,
  'POST /api/patents/:id/customer-checks/:country': ['rd_lead'], 'PUT /api/customer-checks/:id/:country': ['rd_lead'], 'DELETE /api/customer-checks/:id/:country': ['rd_lead'],
  'GET /api/customer-checks/unsettled': ['rd_lead'], 'DELETE /api/customer-checks/unsettled/:id/:country': ['rd_lead'],
  'GET /api/reports': ALL, 'POST /api/reports': ALL, 'GET /api/reports/handling': LEAD, 'PUT /api/reports/:id': LEAD, 'PUT /api/reports/:id/correction': LEAD,
  'PUT /api/knowledge/:id/state': ['rd_lead'], 'GET /api/approvals': ['rd_lead'], 'GET /api/approvals/:id': ['rd_lead'], 'PUT /api/knowledge/:id/approval': ['rd_lead'],
  'GET /api/changes': LEAD, 'POST /api/changes/publish': LEAD, 'DELETE /api/changes/:id': LEAD,
  'GET /api/coverage': LEAD, 'POST /api/coverage': LEAD, 'GET /api/register': LEAD, 'POST /api/patents/:id/register-check': LEAD,
  'GET /api/accounts': LEAD, 'POST /api/accounts': LEAD, 'PUT /api/accounts/:id/state': LEAD, 'PUT /api/accounts/:id/password': LEAD,
  'GET /api/mcp/tokens': ALL, 'POST /api/mcp/tokens': ALL, 'DELETE /api/mcp/tokens/:id': ALL, 'POST /api/mcp/tools/:id': ALL, 'GET /api/mcp/calls': LEAD,
  'GET /mcp': 'token', 'POST /mcp': 'token', 'DELETE /mcp': 'token',
  'GET /api/data-sources': LEAD, 'PUT /api/data-sources/:id': LEAD,
  'GET /api/models': LEAD, 'POST /api/models': LEAD, 'PUT /api/models/:id': LEAD, 'DELETE /api/models/:id': LEAD, 'POST /api/models/:id/test': LEAD,
  'POST /api/model-ids': LEAD, 'POST /api/model-trials': LEAD, 'PUT /api/model-steps/:id': LEAD,
  'GET /api/todo': LEAD, 'GET /api/badges': LEAD, 'GET /api/jobs': LEAD, 'GET /api/jobs/:id': LEAD, 'POST /api/jobs/:id/retry': LEAD, 'POST /api/jobs/:id/close': LEAD,
  'GET /api/schedules': LEAD, 'PUT /api/schedules/:id': LEAD, 'POST /api/schedules/:id/run': LEAD,
  'GET /api/terms': LEAD, 'PUT /api/terms/:id': LEAD,
  'GET /api/review': LEAD, 'POST /api/patents/:id/refetch': LEAD, 'PUT /api/unplaced/:id/slots': LEAD, 'POST /api/domains/:id/label': LEAD, 'POST /api/conclusions/:id/drop': LEAD,
  'PUT /api/patents/:id/review': LEAD, 'POST /api/patents/:id/split': LEAD, 'PUT /api/patents/:id/claim-kinds': LEAD, 'PUT /api/knowledge/:id/review': LEAD, 'PUT /api/conclusions/:id': LEAD,
  'GET /api/uploads': LEAD, 'GET /api/uploads/:id/original': LEAD, 'GET /api/uploads/:id/pages': LEAD, 'GET /api/manual-sources': LEAD, 'POST /api/uploads': LEAD, 'POST /api/uploads/:id/process': LEAD, 'POST /api/uploads/patent-list': LEAD, 'POST /api/knowledge/manual': LEAD,
};

describe('每条路由的权限', () => {
  const ask = (route: string, cookie = '') => {
    const [method, url] = route.split(' ') as [Method, string];
    return app.inject({ method, url: url.replace(/:\w+/g, '0'), headers: { cookie }, ...(method === 'GET' ? {} : { payload: {} }) });
  };
  it('已注册的接口与上表一致，没有登录的除登录和首次配置外一律 401', async () => {
    await app.ready();
    const routes = [...new Set(app.routes.map((r) => `${r.method} ${r.url}`))].filter((r) => !r.startsWith('HEAD '));
    expect(routes.filter((r) => !r.endsWith(' /*')).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const { method, url } of app.routes.filter((r) => r.url.startsWith('/api/') || r.url === '/mcp')) {
      const { statusCode } = await app.inject({ method: method as Method, url: url.replace(/:\w+/g, '0'), ...(method === 'GET' || method === 'HEAD' ? {} : { payload: {} }) });
      const open = EXPECTED[`${method === 'HEAD' ? 'GET' : method} ${url}`] === 'public';
      expect([method, url, statusCode]).toEqual([method, url, !open ? 401 : method === 'GET' || method === 'HEAD' ? 200 : 400]);
    }
  });
  it.each(ROLES)('%s 只能用自己角色的接口，其余 403', async (role) => {
    const cookie = (await as(role)).cookie();
    for (const [route, roles] of Object.entries(EXPECTED)) {
      if (roles === 'public' || route === 'POST /api/logout') continue;
      const { statusCode } = await ask(route, cookie);
      if (roles === 'token') expect(statusCode, route).toBe(401);
      else if (roles.includes(role)) expect([401, 403], route).not.toContain(statusCode);
      else expect(statusCode, route).toBe(403);
    }
  });
  it('没有这个地址时，登录前 401，登录后 404', async () => {
    const portal = buildApp({ db });
    const { call, logIn: enter } = browser(portal);
    expect((await call('GET', 'nothing')).status).toBe(401);
    await enter('engineer', PASSWORD.engineer);
    expect((await call('GET', 'nothing')).status).toBe(404);
    await portal.close();
  });
  it('登录页的文件不用登录', async () => {
    expect((await app.inject({ url: '/index.html' })).statusCode).toBe(200);
  });
  it('没有声明权限的路由，接口不能启动', async () => {
    const bad = buildApp({ db });
    bad.get('/api/forgotten', async () => ({}));
    await expect(bad.ready()).rejects.toThrow('路由没有声明权限：GET /api/forgotten');
  });
  it('没有采集功能时没有采集的接口，但能管理账号', async () => {
    const customer = buildApp({ db });
    const lead = browser(customer);
    await lead.logIn('platform-lead', PASSWORD.platform_lead);
    expect((await lead.call('GET', 'accounts')).status).toBe(200);
    expect((await lead.call('GET', 'jobs')).status).toBe(404);
    await customer.close();
  });
});

describe('登录', () => {
  it('cookie 不给脚本读取，只在本站发送；返回和账号列表里没有密码', async () => {
    const lead = browser();
    const r = await lead.logIn(' Platform-Lead ', PASSWORD.platform_lead);
    expect(r).toMatchObject({ status: 200, body: { id: ids.platform_lead, username: 'platform-lead', displayName: '示例platform_lead', role: 'platform_lead' } });
    expect(Object.keys(r.body)).toHaveLength(4);
    expect(r.setCookie).toMatch(/^mech_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800$/);
    expect((await lead.call('GET', 'accounts')).body.map((a: object) => Object.keys(a).sort())).toEqual(ROLES.map(() => ['displayName', 'enabled', 'id', 'role', 'username']));
    const token = lead.cookie().split('=')[1]!;
    const saved = JSON.stringify([await db.select().from(users), await db.select().from(userSessions)]);
    for (const secret of [token, ...Object.values(PASSWORD)]) expect(saved).not.toContain(secret);
  });
  it('账号不存在与密码错误的提示相同，都要核对一遍密码', async () => {
    const spent = async (username: string) => {
      const from = performance.now();
      expect(await browser().logIn(username, 'wrong-password')).toMatchObject({ status: 401, body: { message: '账号或密码不正确' }, setCookie: null });
      return performance.now() - from;
    };
    const fastest = async (username: string) => Math.min(await spent(username), await spent(username), await spent(username));
    const [known, unknown] = [await fastest('engineer'), await fastest('nobody')];
    expect(unknown).toBeGreaterThan(known / 4);
  });
  it('平台负责人新增的账号能登录', async () => {
    const lead = await as('platform_lead');
    expect(await lead.call('POST', 'accounts', { username: 'New.User', displayName: '示例', role: 'rd_lead', password: 'long-enough' })).toMatchObject({ status: 200, body: {} });
    expect((await browser().logIn('new.user', 'long-enough')).body.role).toBe('rd_lead');
  });
  it('连续错 5 次后，密码正确也要等；同时发来的也算，不存在的账号也一样，别的账号不受影响', async () => {
    for (const name of ['engineer', 'nobody']) {
      const results = await Promise.all(Array.from({ length: 8 }, () => browser().logIn(name, 'wrong-password')));
      expect(results.map((r) => r.status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
    }
    expect(await browser().logIn('engineer', PASSWORD.engineer)).toMatchObject({ status: 429, body: { message: '密码错误次数过多，请 1 分钟后再试' } });
    await as('rd_lead');
  });
  it('一台电脑输错不锁住别的电脑，别处登录成功也不清掉它的次数；换请求头绕不过去', async () => {
    const [wrong, other] = [browser(app, '192.0.2.10'), browser(app, '192.0.2.11')];
    for (let i = 0; i < 5; i++) expect((await wrong.logIn('engineer', 'wrong-password')).status).toBe(401);
    expect((await other.logIn('engineer', PASSWORD.engineer)).status).toBe(200);
    const again = (headers: Record<string, string>, from = wrong) => from.call('POST', 'login', { username: 'Engineer', password: PASSWORD.engineer }, headers);
    expect((await again({})).status).toBe(429);
    for (const name of ['x-forwarded-for', 'x-real-ip', 'forwarded']) expect((await again({ [name]: '192.0.2.99' })).status).toBe(429);
    // 同一个地址的两种写法算同一台
    expect((await again({}, browser(app, '::ffff:192.0.2.10'))).status).toBe(429);
    expect((await wrong.logIn('rd-lead', PASSWORD.rd_lead)).status).toBe(200);
  });
  it('换着地址试同一个账号，总数也有上限；别的账号不受影响', async () => {
    const from = (i: number) => browser(app, `192.0.2.${i}`);
    for (let i = 1; i <= 10; i++) {
      const tries = await Promise.all(Array.from({ length: 5 }, () => from(i).logIn('engineer', 'wrong-password')));
      expect(tries.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    }
    expect((await from(11).logIn('engineer', PASSWORD.engineer)).status).toBe(429);
    expect((await from(11).logIn('rd-lead', PASSWORD.rd_lead)).status).toBe(200);
  }, 60_000);
  it('退出后原来的 cookie 不能再用', async () => {
    const b = await as('engineer');
    const old = b.cookie();
    expect((await b.call('POST', 'logout', {})).setCookie).toContain('Max-Age=0');
    expect((await app.inject({ url: '/api/session', headers: { cookie: old } })).statusCode).toBe(401);
  });
  it('过期的会话不能再用，下次有人登录时清掉', async () => {
    const b = await as('engineer');
    await db.update(userSessions).set({ expiresAt: sql`now() - interval '1 second'` });
    expect((await b.call('GET', 'session')).status).toBe(401);
    await as('rd_lead');
    expect(await db.select().from(userSessions)).toHaveLength(1);
  });
  it('重启接口后不用重新登录', async () => {
    const b = await as('engineer');
    const restarted = buildApp({ db });
    expect((await restarted.inject({ url: '/api/session', headers: { cookie: `other=1; ${b.cookie()}` } })).statusCode).toBe(200);
    await restarted.close();
  });
  it.each<[string, Record<string, string>]>([
    ['别的网站', { origin: 'https://example.test' }],
    ['本机其他端口', { origin: 'http://localhost:9999' }],
    ['没有来源的页面', { origin: 'null' }],
    ['不带 Origin 但标明跨站的', { 'sec-fetch-site': 'same-site' }],
  ])('%s发来的写入请求被拒绝，登录也不行', async (_name, headers) => {
    const lead = await as('platform_lead');
    const host = { host: 'localhost:4317' };
    expect((await lead.call('POST', 'schedules/status/run', undefined, { ...host, ...headers })).status).toBe(403);
    expect((await browser().call('POST', 'login', { username: 'engineer', password: PASSWORD.engineer }, { ...host, ...headers })).status).toBe(403);
    expect((await lead.call('POST', 'jobs/0/close', {}, { ...host, origin: 'http://localhost:4317', 'sec-fetch-site': 'same-origin' })).status).toBe(400);
  });
});

describe('管理账号', () => {
  it('停用后已有的登录立即失效，不能再登录；重新启用后要重新登录', async () => {
    const [lead, engineer] = [await as('platform_lead'), await as('engineer')];
    expect((await engineer.call('GET', 'catalog')).status).toBe(200);
    expect((await lead.call('PUT', `accounts/${ids.engineer}/state`, { enabled: false })).status).toBe(200);
    expect((await engineer.call('GET', 'catalog')).status).toBe(401);
    expect(await browser().logIn('engineer', PASSWORD.engineer)).toMatchObject({ status: 401, body: { message: '账号已停用，请联系平台负责人' } });
    expect(await browser().logIn('engineer', 'wrong-password')).toMatchObject({ body: { message: '账号或密码不正确' } });
    await lead.call('PUT', `accounts/${ids.engineer}/state`, { enabled: true });
    expect((await engineer.call('GET', 'catalog')).status).toBe(401);
    await as('engineer');
  });
  it('直接在库里停用的，也立即失效', async () => {
    const engineer = await as('engineer');
    await db.update(users).set({ disabledAt: sql`now()` }).where(eq(users.id, ids.engineer));
    expect((await engineer.call('GET', 'catalog')).status).toBe(401);
  });
  it('重设密码后，旧密码和已有的登录都失效', async () => {
    const [lead, engineer] = [await as('platform_lead'), await as('engineer')];
    expect((await lead.call('PUT', `accounts/${ids.engineer}/password`, { password: 'another-one' })).status).toBe(200);
    expect((await engineer.call('GET', 'session')).status).toBe(401);
    expect((await browser().logIn('engineer', PASSWORD.engineer)).status).toBe(401);
    expect((await browser().logIn('engineer', 'another-one')).status).toBe(200);
  });
  it('改自己的密码要先填对当前密码；改后本次登录保留，其他地方的失效', async () => {
    const [here, there] = [await as('engineer'), await as('engineer')];
    expect(await here.call('PUT', 'session/password', { current: 'wrong-password', password: 'another-one' })).toMatchObject({ status: 400, body: { message: '当前密码不正确' } });
    expect((await here.call('PUT', 'session/password', { current: PASSWORD.engineer, password: 'another-one' })).status).toBe(200);
    expect((await here.call('GET', 'session')).status).toBe(200);
    expect((await there.call('GET', 'session')).status).toBe(401);
    expect((await browser().logIn('engineer', 'another-one')).status).toBe(200);
  });
  it.each<[string, object, string]>([
    ['账号重复', { username: 'Engineer' }, '账号 engineer 已经有了，请换一个'],
    ['账号有空格', { username: 'a b' }, '账号只能用字母、数字和 . _ -，以字母或数字开头，最多 32 位'],
    ['没有姓名', { displayName: ' ' }, '请填写姓名'],
    ['角色不在范围内', { role: 'admin' }, '请选择角色'],
    ['密码太短', { password: '1234567' }, '密码至少 8 位'],
  ])('%s时不能新增', async (_name, change, message) => {
    const lead = await as('platform_lead');
    expect(await lead.call('POST', 'accounts', { username: 'new', displayName: '示例', role: 'engineer', password: 'long-enough', ...change })).toMatchObject({ status: 400, body: { message } });
    expect(await db.select().from(users)).toHaveLength(3);
  });
  it('不能停用自己，也不能不填当前密码就改自己的密码；没有的账号返回 404', async () => {
    const lead = await as('platform_lead');
    expect(await lead.call('PUT', `accounts/${ids.platform_lead}/state`, { enabled: false })).toMatchObject({ status: 400, body: { message: '不能停用或启用自己的账号' } });
    expect((await lead.call('PUT', `accounts/${ids.platform_lead}/password`, { password: 'another-one' })).status).toBe(400);
    expect((await lead.call('PUT', 'accounts/999999/state', { enabled: false })).status).toBe(404);
    expect((await lead.call('PUT', 'accounts/999999/password', { password: 'another-one' })).status).toBe(404);
  });
  it('两个平台负责人同时停用对方，只有一个成功', async () => {
    const [other] = await db.insert(users).values({ username: 'lead2', displayName: '示例', role: 'platform_lead', passwordHash: hashes.platform_lead }).returning();
    for (let i = 0; i < 5; i++) {
      await db.update(users).set({ disabledAt: null });
      const [one, two] = [await logIn(db, 'platform-lead', PASSWORD.platform_lead), await logIn(db, 'lead2', PASSWORD.platform_lead)];
      const results = await Promise.allSettled([setAccountEnabled(db, one, other!.id, false), setAccountEnabled(db, two, ids.platform_lead, false)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const enabled = (await db.select().from(users)).filter((u) => u.role === 'platform_lead' && !u.disabledAt);
      expect(enabled).toHaveLength(1);
    }
  });
  it('登录途中被停用或重设密码，不会留下会话', async () => {
    const lead = await logIn(db, 'platform-lead', PASSWORD.platform_lead);
    const login = () => logIn(db, 'engineer', PASSWORD.engineer).catch(() => null);
    await Promise.all([login(), setAccountEnabled(db, lead, ids.engineer, false)]);
    expect(await db.select().from(userSessions).where(eq(userSessions.userId, ids.engineer))).toEqual([]);
    await setAccountEnabled(db, lead, ids.engineer, true);
    await Promise.all([login(), resetPassword(db, lead, ids.engineer, 'another-one')]);
    expect(await db.select().from(userSessions).where(eq(userSessions.userId, ids.engineer))).toEqual([]);
  });
});

describe('操作途中登录失效', () => {
  /** 请求头先到，等一会儿再发内容；中间运行 between */
  async function slowly(cookie: string, method: Method, path: string, payload: object, between: () => Promise<unknown>) {
    if (!app.server.listening) await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const body = JSON.stringify(payload);
    return new Promise<number>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, method, path: `/api/${path}`, headers: { cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (reply) => resolve(reply.resume().statusCode!));
      r.on('error', reject);
      r.write(body.slice(0, 5));
      setTimeout(() => { between().then(() => r.end(body.slice(5)), reject); }, 500);
    });
  }
  const account = { username: 'late', displayName: '示例', role: 'engineer' as const, password: 'long-enough' };
  const check = { statusLight: 'WHITE', registerName: '示例登记簿', queryRef: 'Q', checkedBy: '示例查册人', checkedOn: '2026-12-20', publications: ['KR900000002B1'] };
  const targets: [string, Role, Method, string, object, () => Promise<unknown[]>][] = [
    ['新增账号', 'platform_lead', 'POST', 'accounts', account, () => db.select().from(users).where(eq(users.username, 'late'))],
    ['登记查册', 'rd_lead', 'POST', 'patents/KR1020900000002/customer-checks/KR', check, () => db.select().from(schema.customerRegisterChecks)],
  ];
  it.each(targets)('%s：内容还没传完时登录失效，返回 401，不写入', async (_name, role, method, path, payload, written) => {
    expect(await slowly((await as(role)).cookie(), method, path, payload, () => db.delete(userSessions))).toBe(401);
    expect(await written()).toEqual([]);
    // 登录有效时，同样慢慢传能写入
    expect(await slowly((await as(role)).cookie(), method, path, payload, async () => {})).toBe(200);
    expect(await written()).toHaveLength(1);
    await db.delete(schema.customerRegisterChecks);
  });
  it('算密码期间登录失效，新增账号、停用、重设密码和改自己的密码都不写入', async () => {
    const before = await db.select().from(users).orderBy(users.id);
    const works: ((s: Session) => Promise<unknown>)[] = [
      (s) => createAccount(db, s, account), (s) => resetPassword(db, s, ids.engineer, 'another-one'), (s) => setAccountEnabled(db, s, ids.engineer, false),
      (s) => changePassword(db, s, PASSWORD.platform_lead, 'another-one'),
    ];
    for (const [i, work] of works.entries()) {
      const session = await logIn(db, 'platform-lead', PASSWORD.platform_lead);
      // 停用本身不算密码，直接用已经失效的登录
      if (i === 2) await db.delete(userSessions);
      const [result] = await Promise.allSettled([work(session), db.update(userSessions).set({ expiresAt: sql`now() - interval '1 second'` })]);
      expect(result).toMatchObject({ status: 'rejected', reason: { statusCode: 401 } });
    }
    expect(await db.select().from(users).orderBy(users.id)).toEqual(before);
  });
  it('别人在登录页试错，不影响本人改密码；改密码也有次数限制', async () => {
    const engineer = await as('engineer');
    for (let i = 0; i < 5; i++) await browser().logIn('engineer', 'wrong-password');
    expect((await browser().logIn('engineer', PASSWORD.engineer)).status).toBe(429);
    const change = (current: string) => engineer.call('PUT', 'session/password', { current, password: 'another-one' });
    expect((await change(PASSWORD.engineer)).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await change('wrong-password')).status).toBe(400);
    expect((await change('another-one')).status).toBe(429);
  });
});

describe('首个账号与忘记密码', () => {
  it('没有平台负责人时新建一个，密码随机；同时启动或重启都不重复建', async () => {
    await db.delete(users);
    const made = (await Promise.all([ensureFirstAccount(db), ensureFirstAccount(db)])).filter((a) => a !== null);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ username: 'admin', role: 'platform_lead', password: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(await ensureFirstAccount(db)).toBeNull();
    expect((await browser().logIn('admin', made[0]!.password)).status).toBe(200);
  });
  it('admin 已被别的角色占用时换一个名称，不改原来的账号', async () => {
    await db.delete(users);
    await db.insert(users).values({ username: 'admin', displayName: '示例', role: 'engineer', passwordHash: 'x' });
    expect((await ensureFirstAccount(db))!.username).toBe('admin2');
    expect(await db.select({ hash: users.passwordHash }).from(users).where(eq(users.username, 'admin'))).toEqual([{ hash: 'x' }]);
  });
  it('本机命令换成随机密码，原来的登录失效；账号写错或已停用时说明原因', async () => {
    const lead = await as('platform_lead');
    const password = await resetPasswordLocally(db, 'platform-lead');
    expect((await lead.call('GET', 'session')).status).toBe(401);
    expect((await browser().logIn('platform-lead', password)).status).toBe(200);
    await expect(resetPasswordLocally(db, 'nobody')).rejects.toThrow('平台负责人的账号是 platform-lead');
    await db.update(users).set({ disabledAt: sql`now()` }).where(eq(users.id, ids.engineer));
    await expect(resetPasswordLocally(db, 'engineer')).rejects.toThrow('已停用');
  });
  it('演示账号每次启动都换密码并启用，另加的账号不动', async () => {
    const first = await resetDemoAccounts(db);
    expect(first.map((a) => a.role)).toEqual([...ROLES]);
    await db.update(users).set({ disabledAt: sql`now()` }).where(eq(users.username, 'rd'));
    const before = await db.select().from(users).where(eq(users.username, 'rd-lead'));
    const second = await resetDemoAccounts(db);
    expect((await browser().logIn('rd', first[1]!.password)).status).toBe(401);
    expect((await browser().logIn('rd', second[1]!.password)).body.role).toBe('rd_lead');
    expect(await db.select().from(users).where(eq(users.username, 'rd-lead'))).toEqual(before);
  });
});

describe('表结构', () => {
  it('角色不在范围内时拒绝写入，日志里不出现校验值', async () => {
    const error = await db.insert(users).values({ username: 'x', displayName: '示例', role: 'admin' as Role, passwordHash: 'secret-hash' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ cause: { constraint: 'user_role_valid' } });
    expect(JSON.stringify([(error as Error).message, (error as { cause: { detail: string } }).cause.detail])).toContain('secret-hash');
    expect(describeError(error)).toContain('user_role_valid');
    expect(describeError(error)).not.toContain('secret-hash');
  });
  it('接口出错时，窗口里的报错也不带校验值', async () => {
    const lead = await as('platform_lead');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.execute(sql`alter table users add constraint broken check (username <> 'broken')`);
    try {
      expect((await lead.call('POST', 'accounts', { username: 'broken', displayName: '示例', role: 'engineer', password: 'long-enough' })).status).toBe(500);
      const text = log.mock.calls.flat().map(String).join('\n');
      expect(text).toContain('broken');
      expect(text).not.toMatch(/scrypt\$|long-enough/);
    } finally {
      await db.execute(sql`alter table users drop constraint broken`);
      log.mockRestore();
    }
  });
  it('从上一版升级：已有账号原样保留；角色不认识时停下，不改数据', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'mech-migrations-'));
    try {
      cpSync(join(REPO, 'packages/server/migrations/tables'), folder, { recursive: true });
      const journal = join(folder, 'meta/_journal.json');
      const data = JSON.parse(readFileSync(journal, 'utf8')) as { entries: { tag: string }[] };
      const at = data.entries.findIndex((e) => e.tag === '0007_accounts');
      expect(at).toBeGreaterThan(0);
      data.entries.length = at;
      writeFileSync(journal, JSON.stringify(data));
      const old = await newDatabase();
      await migrate(old, { migrationsFolder: folder, migrationsTable: 'migrations_tables' });
      await old.execute(sql`insert into users (username, display_name, role, password_hash) values ('a', '甲', 'rd_lead', 'x'), ('b', '乙', 'other', 'x')`);
      const rows = async () => (await old.execute(sql`select * from users order by id`)).rows;
      const before = await rows();
      await expect(migrateAll(old, { withoutSearch: true })).rejects.toMatchObject({ cause: { constraint: 'user_role_valid' } });
      expect(await rows()).toEqual(before);
      await old.execute(sql`update users set role = 'engineer' where username = 'b'`);
      await migrateAll(old, { withoutSearch: true });
      expect(await rows()).toEqual(before.map((r) => (r.username === 'b' ? { ...r, role: 'engineer' } : r)));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
