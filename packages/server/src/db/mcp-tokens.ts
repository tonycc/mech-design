// 第三方工具的令牌和调用记录

import { createHash, randomBytes } from 'node:crypto';
import type { McpOutcome, McpTokenCreate } from '@mech-design/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { requireSession, type Session, type SessionUser } from './accounts.ts';
import { type Db, UserError } from './client.ts';
import { readPage } from './pages.ts';
import { mcpCalls, mcpTokens, users } from './schema.ts';

/** 带固定开头，误传到别处时认得出来 */
const PREFIX = 'mech_mcp_';
/** 每个账号同时可用的令牌数 */
const MAX_TOKENS = 20;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** 令牌只在新建时返回一次 */
export async function createMcpToken(db: Db, session: Session, { name }: McpTokenCreate): Promise<{ token: string }> {
  const token = `${PREFIX}${randomBytes(32).toString('base64url')}`;
  const userId = session.user.id;
  await db.transaction(async (tx) => {
    // 锁住账号，同时停用账号的要等这里写完，再把新令牌一起停用
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    await requireSession(tx, session);
    if ((await tx.$count(mcpTokens, and(eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt)))) >= MAX_TOKENS) throw new UserError(`可用的令牌最多 ${MAX_TOKENS} 个，请先停用不用的`);
    await tx.insert(mcpTokens).values({ userId, name, tokenHash: hash(token) });
  });
  return { token };
}

/** all 为真时列出所有账号的，否则只列自己的 */
export const listMcpTokens = (db: Db, user: SessionUser, all: boolean) =>
  db.select({ id: mcpTokens.id, name: mcpTokens.name, owner: users.displayName, createdAt: mcpTokens.createdAt, active: sql<boolean>`${mcpTokens.revokedAt} is null` })
    .from(mcpTokens).innerJoin(users, eq(users.id, mcpTokens.userId)).where(all ? undefined : eq(mcpTokens.userId, user.id))
    .orderBy(sql`${mcpTokens.revokedAt} is not null`, desc(mcpTokens.id));

/** 停用后不能恢复。没有这个令牌，或不归自己管时返回 null */
export async function revokeMcpToken(db: Db, user: SessionUser, all: boolean, id: number) {
  const { rowCount } = await db.update(mcpTokens).set({ revokedAt: sql`coalesce(${mcpTokens.revokedAt}, now())` }).where(and(eq(mcpTokens.id, id), all ? undefined : eq(mcpTokens.userId, user.id)));
  return rowCount ? {} : null;
}

/** 每次请求都查一次：令牌或账号停用后立即返回 null */
export async function findMcpToken(db: Db, token: string): Promise<number | null> {
  const [found] = await db.select({ id: mcpTokens.id }).from(mcpTokens).innerJoin(users, eq(users.id, mcpTokens.userId))
    .where(and(eq(mcpTokens.tokenHash, hash(token)), isNull(mcpTokens.revokedAt), isNull(users.disabledAt)));
  return found?.id ?? null;
}

/** 令牌的名称和所属的人，报错时记下 */
export async function mcpTokenOwner(db: Db, id: number): Promise<{ by: string; via: string }> {
  const [found] = await db.select({ by: users.displayName, via: mcpTokens.name }).from(mcpTokens).innerJoin(users, eq(users.id, mcpTokens.userId)).where(eq(mcpTokens.id, id));
  return found!;
}

/** 数据库存不了空字符和残缺的字符，去掉后再存 */
export const storable = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\uFFFD');
  if (Array.isArray(value)) return value.map(storable);
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [storable(k), storable(v)])) : value;
};
export const logMcpCall = (db: Db, { tokenId, tool, arguments: args, outcome }: { tokenId: number; tool: string; arguments: unknown; outcome: McpOutcome }) =>
  db.insert(mcpCalls).values({ tokenId, tool: storable(tool) as string, arguments: storable(args), outcome });

export const listMcpCalls = (db: Db, page?: string) =>
  readPage(db, page, (tx) => tx.$count(mcpCalls), (tx, limit, offset) => tx.select({ id: mcpCalls.id, calledAt: mcpCalls.calledAt, owner: users.displayName, token: mcpTokens.name, tool: mcpCalls.tool, arguments: mcpCalls.arguments, outcome: mcpCalls.outcome })
    .from(mcpCalls).innerJoin(mcpTokens, eq(mcpTokens.id, mcpCalls.tokenId)).innerJoin(users, eq(users.id, mcpTokens.userId))
    .orderBy(desc(mcpCalls.id)).limit(limit).offset(offset));
