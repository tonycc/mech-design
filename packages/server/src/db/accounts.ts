import { createHash, randomBytes } from 'node:crypto';
import { type AccountCreate, ROLE_NAME, ROLES, type Role } from '@mech-design/shared';
import { and, asc, eq, gt, isNull, lte, ne, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { hashPassword, newPassword, verifyPassword } from './password.ts';
import { mcpTokens, users, userSessions } from './schema.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 已登录的账号；不含密码校验值 */
export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
}
/** 一次登录：账号和令牌 */
export interface Session {
  user: SessionUser;
  token: string;
}
const PUBLIC = { id: users.id, username: users.username, displayName: users.displayName, role: users.role };

/** 会话从登录起 7 天后过期 */
export const SESSION_DAYS = 7;
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/** 账号不存在与密码错误，提示和耗时都一样；密码正确才说明已停用 */
export async function logIn(db: Db, username: string, password: string, secure = false): Promise<Session> {
  const [saved] = await db.select().from(users).where(eq(users.username, username));
  const matched = await verifyPassword(password, saved?.passwordHash);
  const wrong = () => Object.assign(new UserError('账号或密码不正确'), { statusCode: 401 });
  if (!saved || !matched) throw wrong();
  return db.transaction(async (tx) => {
    // 核对密码要花时间，这期间可能被停用或重设了密码，锁住后再看一次
    const [user] = await tx.select().from(users).where(eq(users.id, saved.id)).for('update');
    if (!user || user.passwordHash !== saved.passwordHash) throw wrong();
    if (user.disabledAt) throw Object.assign(new UserError('账号已停用，请联系平台负责人'), { statusCode: 401 });
    return newSession(tx, { id: user.id, username: user.username, displayName: user.displayName, role: user.role }, secure);
  });
}
/** 用 https 时签发的令牌以它开头。以前用 http 时签发的可能已被别人看到，配置证书后不再认 */
export const SECURE_TOKEN = 's.';
export async function newSession(tx: Tx, user: SessionUser, secure: boolean): Promise<Session> {
  const token = (secure ? SECURE_TOKEN : '') + randomBytes(32).toString('base64url');
  await tx.delete(userSessions).where(lte(userSessions.expiresAt, sql`now()`));
  await tx.insert(userSessions).values({ tokenHash: tokenHash(token), userId: user.id, expiresAt: sql`now() + make_interval(days => ${SESSION_DAYS})` });
  return { user, token };
}

/** 每次请求都查一次：会话过期、账号停用后立即返回 null */
export async function findSession(db: Db | Tx, token: string): Promise<SessionUser | null> {
  const [user] = await db.select(PUBLIC).from(userSessions).innerJoin(users, eq(users.id, userSessions.userId))
    .where(and(eq(userSessions.tokenHash, tokenHash(token)), gt(userSessions.expiresAt, sql`now()`), isNull(users.disabledAt)));
  return user ?? null;
}

export async function logOut(db: Db, token: string): Promise<void> {
  await db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash(token)));
}

/** 算密码要花时间，这期间可能已停用、重设密码或退出。在写入的事务里锁住账号后再确认一次 */
export async function requireSession(tx: Tx, { user, token }: Session): Promise<void> {
  if ((await findSession(tx, token))?.id !== user.id) throw Object.assign(new UserError('请重新登录'), { statusCode: 401 });
}

/** 改自己的密码；当前这次登录保留，其他地方的登录失效 */
export async function changePassword(db: Db, session: Session, current: string, password: string): Promise<void> {
  const userId = session.user.id;
  const [saved] = await db.select().from(users).where(eq(users.id, userId));
  if (!(await verifyPassword(current, saved?.passwordHash)) || !saved) throw new UserError('当前密码不正确');
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    const [now] = await tx.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).for('update');
    await requireSession(tx, session);
    if (now?.passwordHash !== saved.passwordHash) throw new UserError('密码刚刚被改过，请重试');
    await tx.update(users).set({ passwordHash, updatedAt: sql`now()` }).where(eq(users.id, userId));
    await tx.delete(userSessions).where(and(eq(userSessions.userId, userId), ne(userSessions.tokenHash, tokenHash(session.token))));
  });
}

export const listAccounts = (db: Db) =>
  db.select({ ...PUBLIC, enabled: sql<boolean>`${users.disabledAt} is null` }).from(users).orderBy(asc(users.id));

/** 锁住全部启用的平台负责人，再确认操作人的登录仍有效。两个平台负责人同时停用对方时，后一个会被拒绝；加上不能停用自己，总会留下一个 */
async function asLead<T>(db: Db, actor: Session, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(and(eq(users.role, 'platform_lead'), isNull(users.disabledAt))).orderBy(asc(users.id)).for('update');
    await requireSession(tx, actor);
    return work(tx);
  });
}

export async function createAccount(db: Db, actor: Session, { password, ...account }: AccountCreate): Promise<void> {
  const passwordHash = await hashPassword(password);
  await asLead(db, actor, async (tx) => {
    const [created] = await tx.insert(users).values({ ...account, passwordHash }).onConflictDoNothing().returning({ id: users.id });
    if (!created) throw new UserError(`账号 ${account.username} 已经有了，请换一个`);
  });
}

/** 停用后原来的登录和第三方工具的令牌立即失效，重新启用也不恢复。没有这个账号时返回 null */
export async function setAccountEnabled(db: Db, actor: Session, id: number, enabled: boolean) {
  if (id === actor.user.id) throw new UserError('不能停用或启用自己的账号');
  return asLead(db, actor, async (tx) => {
    const [changed] = await tx.update(users).set({ disabledAt: enabled ? null : sql`coalesce(${users.disabledAt}, now())`, updatedAt: sql`now()` })
      .where(eq(users.id, id)).returning({ id: users.id });
    if (!changed) return null;
    if (!enabled) {
      await signOut(tx, id);
    }
    return {};
  });
}

/** 登录和第三方工具的令牌一起失效：密码可能已泄露，对方也能用它新建令牌 */
async function signOut(tx: Tx, id: number) {
  await tx.delete(userSessions).where(eq(userSessions.userId, id));
  await tx.update(mcpTokens).set({ revokedAt: sql`now()` }).where(and(eq(mcpTokens.userId, id), isNull(mcpTokens.revokedAt)));
}

/** 重设后原来的登录和令牌立即失效 */
async function setPassword(tx: Tx, id: number, passwordHash: string) {
  const [changed] = await tx.update(users).set({ passwordHash, updatedAt: sql`now()` }).where(eq(users.id, id)).returning({ id: users.id });
  if (!changed) return null;
  await signOut(tx, id);
  return {};
}

/** 平台负责人重设他人的密码。没有这个账号时返回 null */
export async function resetPassword(db: Db, actor: Session, id: number, password: string) {
  if (id === actor.user.id) throw new UserError('自己的密码请用“修改密码”');
  const passwordHash = await hashPassword(password);
  return asLead(db, actor, (tx) => setPassword(tx, id, passwordHash));
}

/** 本机命令用：换成随机密码并返回。不改变停用状态 */
export async function resetPasswordLocally(db: Db, username: string): Promise<string> {
  const [user] = await db.select().from(users).where(eq(users.username, username));
  if (!user) {
    const leads = await db.select({ username: users.username }).from(users).where(and(eq(users.role, 'platform_lead'), isNull(users.disabledAt))).orderBy(asc(users.id));
    throw new UserError(`没有账号 ${username}。${leads.length ? `平台负责人的账号是 ${leads.map((l) => l.username).join('、')}` : '还没有平台负责人账号，启动门户时会自动新建'}`);
  }
  if (user.disabledAt) throw new UserError(`账号 ${username} 已停用，请由平台负责人在“账号”页启用`);
  const password = newPassword();
  const passwordHash = await hashPassword(password);
  await db.transaction((tx) => setPassword(tx, user.id, passwordHash));
  return password;
}

export interface NewAccount { username: string; password: string; role: Role }

/** 没有启用的平台负责人时新建一个，密码随机；已经有了就返回 null */
export async function ensureFirstAccount(db: Db): Promise<NewAccount | null> {
  const password = newPassword();
  const passwordHash = await hashPassword(password);
  const role = 'platform_lead';
  return db.transaction(async (tx) => {
    // 同时启动两个门户时，只由一个新建
    await tx.execute(sql`lock table ${users} in share row exclusive mode`);
    const all = await tx.select({ username: users.username, role: users.role, disabledAt: users.disabledAt }).from(users);
    if (all.some((u) => u.role === role && !u.disabledAt)) return null;
    let username = 'admin';
    for (let n = 2; all.some((u) => u.username === username); n++) username = `admin${n}`;
    await tx.insert(users).values({ username, displayName: ROLE_NAME[role], role, passwordHash });
    return { username, password, role };
  });
}

/** 演示用的库：三种角色各一个账号，每次启动都换新密码并启用；自己另加的账号不动 */
export async function resetDemoAccounts(db: Db): Promise<NewAccount[]> {
  const names: Record<Role, string> = { platform_lead: 'platform', rd_lead: 'rd', engineer: 'engineer' };
  const accounts: NewAccount[] = [];
  for (const role of ROLES) {
    const password = newPassword();
    const values = { displayName: `${ROLE_NAME[role]}（示例）`, role, passwordHash: await hashPassword(password) };
    await db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values({ username: names[role], ...values })
        .onConflictDoUpdate({ target: users.username, set: { ...values, disabledAt: null, updatedAt: sql`now()` } }).returning({ id: users.id });
      await tx.delete(userSessions).where(eq(userSessions.userId, user!.id));
    });
    accounts.push({ username: names[role], password, role });
  }
  return accounts;
}
