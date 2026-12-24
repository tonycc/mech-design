import { DrizzleQueryError } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;

/** 能直接给使用者看的错误：写明原因和下一步 */
export class UserError extends Error {}

/** 写进日志的错误。数据库报错里带着每个参数和整行内容，其中有密码和密钥的校验值，只留语句和原因 */
export function describeError(error: unknown): unknown {
  if (!(error instanceof DrizzleQueryError)) return error;
  const { message, code, constraint } = (error.cause ?? {}) as { message?: string; code?: string; constraint?: string };
  return [`数据库出错：${message ?? '原因不明'}${code ? `（${[code, constraint].filter(Boolean).join(' ')}）` : ''}`, error.query, error.stack?.slice(error.stack.indexOf('\n    at ') + 1)].join('\n');
}

export function connect(url = process.env.DATABASE_URL): { db: Db; close: () => Promise<void> } {
  if (!url) throw new Error('未设置 DATABASE_URL。本机可先运行一次 pnpm dev，会自动建好数据库');
  const pool = new pg.Pool({ connectionString: url });
  // 没有监听时，数据库重启会让整个进程退出；空闲连接断开后，下次查询会重新连接
  pool.on('error', (e) => console.error(`数据库连接断开：${e.message}`));
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
