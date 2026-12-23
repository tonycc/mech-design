import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;

/** 能直接给使用者看的错误：写明原因和下一步 */
export class UserError extends Error {}

export function connect(url = process.env.DATABASE_URL): { db: Db; close: () => Promise<void> } {
  if (!url) throw new Error('未设置 DATABASE_URL。本机可先运行一次 pnpm portal，会自动建好数据库');
  const pool = new pg.Pool({ connectionString: url });
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
