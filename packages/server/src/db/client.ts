import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;

/** 能直接给使用者看的错误：写明原因和下一步 */
export class UserError extends Error {}

export function connect(url = process.env.DATABASE_URL): { db: Db; close: () => Promise<void> } {
  if (!url) throw new Error('未设置 DATABASE_URL。本机可先运行一次 pnpm portal，会自动建好数据库');
  const pool = new pg.Pool({ connectionString: url });
  // 没有监听时，数据库重启会让整个进程退出；空闲连接断开后，下次查询会重新连接
  pool.on('error', (e) => console.error(`数据库连接断开：${e.message}`));
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
