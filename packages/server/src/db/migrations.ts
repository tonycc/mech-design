import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Db } from './client.ts';

const folder = (name: string) => fileURLToPath(new URL(`../../migrations/${name}`, import.meta.url));

export async function hasPgroonga(db: Db): Promise<boolean> {
  const { rowCount } = await db.execute(sql`select 1 from pg_available_extensions where name = 'pgroonga'`);
  return rowCount === 1;
}

/** 建表，再建 PGroonga 全文索引；collection 另建采集和处理用的表，运行的系统都要建，只有测试会不建。普通 PostgreSQL 没有这个扩展，只能在本地测试时跳过第二步 */
export async function migrateAll(db: Db, options: { withoutSearch?: boolean; collection?: boolean } = {}): Promise<void> {
  if (!options.withoutSearch && !(await hasPgroonga(db))) {
    throw new Error('数据库没有 PGroonga 扩展。请使用 deploy/compose.yaml 中的镜像；只做本地测试可加 --without-search');
  }
  await migrate(db, { migrationsFolder: folder('tables'), migrationsTable: 'migrations_tables' });
  if (!options.withoutSearch) await migrate(db, { migrationsFolder: folder('search'), migrationsTable: 'migrations_search' });
  if (options.collection) await migrate(db, { migrationsFolder: folder('collection'), migrationsTable: 'migrations_collection' });
}
