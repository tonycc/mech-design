import { can, type Permission } from '@mech-design/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { findSession, SECURE_TOKEN, type Session, SESSION_DAYS } from '../db/accounts.ts';
import { type Db, UserError } from '../db/client.ts';
import { findMcpToken } from '../db/mcp-tokens.ts';

/** 路由需要的权限；public 不用登录，只给登录接口和页面文件；token 只认第三方工具的令牌，不认登录 */
export type Access = Permission | 'public' | 'token';
declare module 'fastify' {
  interface FastifyContextConfig {
    allow?: Access;
  }
  interface FastifyRequest {
    session: Session | null;
    /** 第三方工具所用令牌的编号 */
    mcpToken: number | null;
  }
  interface FastifyInstance {
    /** 已注册的全部路由，供测试逐条核对 */
    routes: { method: string; url: string }[];
  }
}

const refuse = (statusCode: number, message: string) => Object.assign(new UserError(message), { statusCode });

/** 写入的请求只接受门户自己的页面发出的。SameSite 不区分端口，本机其他端口上的网页要靠这里拦住；命令行工具不带这两个请求头 */
function sameOrigin({ headers }: FastifyRequest): boolean {
  const { origin, host } = headers;
  if (origin !== undefined) return URL.canParse(origin) && new URL(origin).host === host;
  return [undefined, 'same-origin', 'none'].includes(headers['sec-fetch-site'] as string | undefined);
}

/** 所有请求先过这里：没有声明权限的路由不能启动，没有登录的一律拒绝。cookie 的名称由启动方指定：同一台电脑上不同端口的门户共用 cookie，重名会互相顶掉 */
export function guard(app: FastifyInstance, db: Db, cookie: string, secure = false) {
  const declared: { method: string; url: string; config?: { allow?: Access } }[] = [];
  app.decorate('routes', declared);
  app.decorateRequest('session', null);
  app.decorateRequest('mcpToken', null);
  app.addHook('onRoute', (route) => { declared.push(route as (typeof declared)[number]); });
  app.addHook('onReady', async () => {
    const missing = declared.filter((r) => !r.config?.allow);
    if (missing.length) throw new Error(`路由没有声明权限：${missing.map((r) => `${r.method} ${r.url}`).join('、')}`);
  });
  const authorize = async (request: FastifyRequest, token: string | undefined) => {
    const { allow } = request.routeOptions.config;
    const user = token && (!secure || token.startsWith(SECURE_TOKEN)) && (await findSession(db, token));
    if (!token || !user) throw refuse(401, '请先登录');
    request.session = { user, token };
    // 没有这个地址时，登录后才说没有找到
    if (!request.is404 && (!allow || allow === 'public' || allow === 'token' || !can(user.role, allow))) throw refuse(403, '你的账号没有这个权限');
  };
  const authorizeToken = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    request.mcpToken = token ? await findMcpToken(db, token) : null;
    if (request.mcpToken === null) {
      reply.header('www-authenticate', 'Bearer');
      throw refuse(401, '令牌无效或已停用，请在门户的“MCP 接入”页新建');
    }
  };
  app.addHook('onRequest', async (request, reply) => {
    if (!['GET', 'HEAD'].includes(request.method) && !sameOrigin(request)) throw refuse(403, '请在门户页面里操作');
    if (request.routeOptions.config.allow === 'token') return authorizeToken(request, reply);
    if (request.routeOptions.config.allow !== 'public') await authorize(request, readCookie(request.headers.cookie, cookie));
  });
  // 请求内容可能传得很慢，读完时登录或许已经失效，写入前再查一次
  app.addHook('preHandler', async (request, reply) => {
    if (request.mcpToken !== null) return authorizeToken(request, reply);
    if (request.session && !['GET', 'HEAD'].includes(request.method)) await authorize(request, request.session.token);
  });
  const write = (reply: FastifyReply, value: string, maxAge: number) =>
    reply.header('set-cookie', `${cookie}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
  return {
    keep: (reply: FastifyReply, token: string) => write(reply, token, SESSION_DAYS * 86_400),
    clear: (reply: FastifyReply) => write(reply, '', 0),
  };
}

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** 登录按来源和账号一起计数，一台电脑输错不会锁住别的电脑上的同一个账号。
 *  只取连接的地址，不认 X-Forwarded-For，否则换个请求头就能一直试。Docker Desktop 上所有访问都是同一个地址，这时等于只按账号计数，所以不能只按来源限制 */
export const loginKey = (request: FastifyRequest, username: string) => JSON.stringify([request.socket.remoteAddress?.replace(/^::ffff:/, ''), username]);

const TRIES = 5;
/** 同一个账号不分来源，1 分钟内最多试这么多次，免得换着地址一直试。远多于 5，一台电脑用不完，锁不住别人 */
export const ACCOUNT_TRIES = 50;
const WAIT_MS = 60_000;
/** 记的账号太多时先忘掉最早的，免得占满内存 */
const REMEMBERED = 10_000;

/** 同一个 key 连续错 5 次，等 1 分钟。不存在的账号也一样，免得能试出哪些账号存在。fixed 表示从第一次起满 1 分钟就重新计，不因为后面又试而延长 */
export function limitTries(now: () => number = Date.now, { max = TRIES, fixed = false } = {}) {
  const tries = new Map<string, { count: number; until: number }>();
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    let mine = tries.get(key);
    if (!mine || mine.until <= now()) mine = { count: 0, until: 0 };
    if (mine.count >= max) throw refuse(429, '密码错误次数过多，请 1 分钟后再试');
    // 先记一次再核对，同时发来的多个请求也不能多试
    if (!fixed || mine.count === 0) mine.until = now() + WAIT_MS;
    mine.count += 1;
    tries.delete(key);
    tries.set(key, mine);
    if (tries.size > REMEMBERED) tries.delete(tries.keys().next().value!);
    const result = await work();
    tries.delete(key);
    return result;
  };
}
