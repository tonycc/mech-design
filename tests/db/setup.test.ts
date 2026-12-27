import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, connect, type Db, getTodo, hasPgroonga, migrateAll, newSetupCode, schema } from '@mech-design/server';
import { MODEL_STEPS } from '@mech-design/shared';

const admin = connect();
const search = await hasPgroonga(admin.db);
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const password = 'long-enough-1';
let db: Db;
let close: () => Promise<void>;
const apps: ReturnType<typeof buildApp>[] = [];
const open = (options: Partial<Parameters<typeof buildApp>[0]> = {}) => {
  const app = buildApp({ db, collection: true, runsJobs: true, setup: true, modelSecret: undefined, ...options });
  apps.push(app);
  return app;
};
let app: ReturnType<typeof buildApp>;
const call = async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, cookie = '', on = app) => {
  const r = await on.inject({ method, url: `/api/${path}`, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json(), setCookie: String(r.headers['set-cookie'] ?? '') };
};
const step = async (on = app) => (await call('GET', 'setup', undefined, '', on)).body.step;
const create = (code: string, more: object = {}) => call('POST', 'setup/account', { code, username: 'lead', password, ...more });

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !search, collection: true });
});
beforeEach(async () => {
  await db.delete(schema.setupState);
  await db.delete(schema.users);
  app = open();
});
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); });
afterAll(async () => {
  await close();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

describe('首次配置', () => {
  it('用初始化码建平台负责人账号，建好就登录，接着配置，最后点进入平台才算完成', async () => {
    const code = await newSetupCode(db);
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(await step()).toBe('account');
    expect((await call('POST', 'setup/code', { code })).status).toBe(200);

    const made = await create(code);
    expect(made).toMatchObject({ status: 200, body: { username: 'lead', displayName: 'lead', role: 'platform_lead' } });
    const cookie = made.setCookie.split(';')[0]!;
    expect((await call('GET', 'session', undefined, cookie)).body.username).toBe('lead');

    // 中途关掉，下次登录后接着配
    expect(await step()).toBe('models');
    expect((await call('PUT', 'setup/finish', {})).status).toBe(401);
    expect(await step()).toBe('models');
    expect((await call('PUT', 'setup/finish', {}, cookie)).status).toBe(200);
    expect(await step()).toBe('done');
  });

  it('抄写时的小写、空格和看错的字母都认', async () => {
    const code = await newSetupCode(db);
    const typed = ` ${code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `;
    expect((await create(typed, { displayName: '示例' })).body.displayName).toBe('示例');
  });

  it('初始化码不对、已换新的、还没有生成的都不能建账号', async () => {
    expect((await create('0000-0000-0000-0000')).body.message).toContain('初始化码不正确');
    const old = await newSetupCode(db);
    const now = await newSetupCode(db);
    for (const code of [old, 'ABCD', '-']) {
      expect((await call('POST', 'setup/code', { code })).status).toBe(400);
      expect((await create(code)).status).toBe(400);
    }
    expect((await create('')).body.message).toContain('请填写初始化码');
    expect((await create(now, { password: '1234567' })).status).toBe(400);
    expect(await db.$count(schema.users)).toBe(0);
    expect((await create(now)).status).toBe(200);
  });

  it('只能用一次；同时提交两份只建一个账号', async () => {
    const code = await newSetupCode(db);
    const both = await Promise.all([create(code), create(code, { username: 'other' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await create(code, { username: 'third' })).status).toBe(400);
    expect(await db.$count(schema.users)).toBe(1);
    await expect(newSetupCode(db)).rejects.toThrow('已经有平台负责人账号');
  });

  it('库里不存初始化码原文', async () => {
    const code = await newSetupCode(db);
    const [row] = await db.select().from(schema.setupState);
    expect(row!.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code.replaceAll('-', ''));
  });

  it('不是新装的系统不用配置，也没有这些接口', async () => {
    await db.insert(schema.users).values({ username: 'lead', displayName: '示例', role: 'platform_lead', passwordHash: 'x' });
    expect(await step()).toBe('done');
    const dev = open({ setup: false });
    await db.delete(schema.users);
    expect(await step(dev)).toBe('done');
    expect((await call('POST', 'setup/account', { code: 'x' }, '', dev)).status).toBe(401);
  });

  it('用 https 时 cookie 只在 https 下发送', async () => {
    const plain = await create(await newSetupCode(db));
    expect(plain.setCookie).toContain('HttpOnly');
    expect(plain.setCookie).not.toContain('Secure');
    const dir = mkdtempSync(join(tmpdir(), 'mech-cert-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], { stdio: 'ignore' });
    const https = open({ https: { cert: readFileSync(join(dir, 'cert')), key: readFileSync(join(dir, 'key')) } });
    rmSync(dir, { recursive: true });
    const login = (await call('POST', 'login', { username: 'lead', password }, '', https)).setCookie!;
    expect(login).toContain('; Secure');
    // 配置证书以前的登录是用 http 传的，不再认；换后重新登录的能用
    const session = (cookie: string, on?: typeof https) => call('GET', 'session', undefined, cookie.split(';')[0]!, on);
    expect((await session(plain.setCookie!)).status).toBe(200);
    expect((await session(plain.setCookie!, https)).status).toBe(401);
    expect((await session(login, https)).status).toBe(200);
  });

  it('没有配的大模型列在待办', async () => {
    expect((await getTodo(db, '2026-12-27')).models).toEqual({ none: true, steps: [...MODEL_STEPS] });
  });
});
