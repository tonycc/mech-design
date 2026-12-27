// 新装系统的首次配置：用服务器上生成的初始化码建第一个平台负责人账号，之后用这个账号登录，接着配置大模型

import { createHash, randomBytes } from 'node:crypto';
import type { FirstAccount } from '@mech-design/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { newSession, type Session } from './accounts.ts';
import { type Db, UserError } from './client.ts';
import { hashPassword } from './password.ts';
import { setupState, users } from './schema.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** account 还没有平台负责人账号；models 账号已建好，大模型还没有配完；done 不用配置 */
export type SetupStep = 'account' | 'models' | 'done';

/** 去掉了容易看错的 I、L、O、U */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const digest = (code: string) => createHash('sha256').update(code).digest('hex');
const hasLead = async (db: Db | Tx) => (await db.$count(users, and(eq(users.role, 'platform_lead'), isNull(users.disabledAt)))) > 0;
const read = async (db: Db | Tx) => (await db.select().from(setupState))[0];

export async function setupStep(db: Db): Promise<SetupStep> {
  if (!(await hasLead(db))) return 'account';
  const row = await read(db);
  return row && !row.finishedAt ? 'models' : 'done';
}

/** 生成初始化码，以前的随之失效。库里只存校验值，忘了就再生成一个 */
export async function newSetupCode(db: Db): Promise<string> {
  const code = [...randomBytes(16)].map((b) => LETTERS[b % 32]).join('');
  await db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${users} in share row exclusive mode`);
    if (await hasLead(tx)) throw new UserError('已经有平台负责人账号，不再需要初始化码，请直接登录');
    await tx.insert(setupState).values({ codeHash: digest(code) }).onConflictDoUpdate({ target: setupState.id, set: { codeHash: digest(code), finishedAt: null } });
  });
  return code.match(/.{4}/g)!.join('-');
}

/** code 须已经过 SetupCode 整理 */
export async function checkSetupCode(db: Db | Tx, code: string): Promise<void> {
  if (await hasLead(db)) throw new UserError('已经有平台负责人账号，请刷新页面后登录');
  const row = await read(db);
  if (!row?.codeHash || row.codeHash !== digest(code)) throw new UserError('初始化码不正确。可在服务器上运行 mech-design setup-code 重新生成');
}

/** 建账号并登录，初始化码随之失效。没有填姓名的显示账号 */
export async function createFirstLead(db: Db, { code, username, displayName, password }: FirstAccount, secure = false): Promise<Session> {
  // 先核对初始化码，免得谁都能让服务器反复计算密码
  await checkSetupCode(db, code);
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${users} in share row exclusive mode`);
    await checkSetupCode(tx, code);
    const [user] = await tx.insert(users).values({ username, displayName: displayName || username, role: 'platform_lead', passwordHash }).onConflictDoNothing()
      .returning({ id: users.id, username: users.username, displayName: users.displayName, role: users.role });
    if (!user) throw new UserError(`账号 ${username} 已经有了，请换一个`);
    await tx.update(setupState).set({ codeHash: null });
    return newSession(tx, user, secure);
  });
}

export async function finishSetup(db: Db): Promise<void> {
  await db.update(setupState).set({ finishedAt: sql`coalesce(${setupState.finishedAt}, now())` });
}
