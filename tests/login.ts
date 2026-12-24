// 调接口的用例都要先登录
import { createHash, randomBytes } from 'node:crypto';
import { type buildApp, type Db, schema } from '@mech-design/server';
import type { Role } from '@mech-design/shared';
import { sql } from 'drizzle-orm';

type App = ReturnType<typeof buildApp>;
interface Request { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; query?: Record<string, string | string[]>; payload?: object | string; headers?: Record<string, string> }
const COOKIE = 'mech_session';
const cookies = new WeakMap<Db, Map<Role, Promise<string>>>();

/** 直接写入账号和会话，不核对密码；登录过程本身见 tests/db/accounts.test.ts */
async function newSession(db: Db, role: Role): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const [user] = await db.insert(schema.users).values({ username: `test-${role}`, displayName: '测试账号', role, passwordHash: 'x' }).returning();
  await db.insert(schema.userSessions).values({ tokenHash: createHash('sha256').update(token).digest('hex'), userId: user!.id, expiresAt: sql`now() + interval '1 hour'` });
  return `${COOKIE}=${token}`;
}

/** 用某个角色的账号调接口；每个库每种角色只建一个账号 */
export function signedIn(app: App, db: Db, role: Role = 'platform_lead') {
  return {
    inject: async (request: Request) => {
      const known = cookies.get(db) ?? new Map<Role, Promise<string>>();
      cookies.set(db, known);
      if (!known.has(role)) known.set(role, newSession(db, role));
      return app.inject({ ...request, headers: { ...request.headers, cookie: await known.get(role)! } });
    },
    close: () => app.close(),
  };
}
