import { readFileSync } from 'node:fs';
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

/** 每一套迁移做到了哪一步，用迁移生成的时间表示；还没有建表的没有这一项 */
export type Applied = Record<string, number>;
export async function appliedMigrations(db: Db): Promise<Applied> {
  const applied: Applied = {};
  for (const name of ['tables', 'search', 'collection']) {
    const table = `drizzle.migrations_${name}`;
    const { rows: [found] } = await db.execute<{ found: boolean }>(sql`select to_regclass(${table}) is not null as found`);
    if (!found!.found) continue;
    const { rows: [last] } = await db.execute<{ at: string | null }>(sql`select max(created_at) as at from ${sql.raw(table)}`);
    // 第一次建表中途断了，只有空的迁移记录表，按还没有建表处理
    if (last!.at !== null) applied[name] = Number(last!.at);
  }
  return applied;
}
const journal = (name: string) => (JSON.parse(readFileSync(`${folder(name)}/meta/_journal.json`, 'utf8')) as { entries: { when: number; tag: string }[] }).entries;
/** 数据库来自删除品类和部位以前的版本：更新表结构会清空其中的知识，只有本机开发用的才这样做 */
export const isTooOld = (applied: Applied): boolean => applied.tables !== undefined && applied.tables < journal('tables').find((e) => e.tag === '0020_remove-categories')!.when;
/** 不能直接升级时怎么办 */
export const TOO_OLD = '现有的数据来自 v0.2.0 或更早的版本，知识的格式已不支持，不能直接升级。请重新安装：停用并移走原来的，或用 --dir、--project 另装一套，再按专利号重新抓取';
/** 数据库来自更新的版本，这一版程序不认识它的表结构 */
export const isNewer = (applied: Applied): boolean =>
  Object.entries(applied).some(([name, at]) => at > Math.max(...journal(name).map((e) => e.when)));
