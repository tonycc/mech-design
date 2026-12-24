import type { DataSourceUpdate } from '@mech-design/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { dataSources } from './collection-schema.ts';

const describe = ({ nextFetchAt: _n, pausedUntil: _p, ...row }: typeof dataSources.$inferSelect) => row;

export async function listDataSources(db: Db) {
  return (await db.select().from(dataSources).orderBy(asc(dataSources.id))).map(describe);
}

/** 没有这个数据源时返回 null */
export async function updateDataSource(db: Db, id: number, { revision, settings }: DataSourceUpdate) {
  const [row] = await db.update(dataSources).set({ ...settings, revision: sql`${dataSources.revision} + 1` }).where(and(eq(dataSources.id, id), eq(dataSources.revision, revision))).returning();
  if (row) return describe(row);
  const [current] = await db.select({ name: dataSources.name }).from(dataSources).where(eq(dataSources.id, id));
  if (current) throw new UserError(`“${current.name}”已在别处改过，没有保存。请关闭后重新打开再改`);
  return null;
}

/** 每次请求前必须经过这里：已停用的一律拒绝 */
export async function requireFetchSource(db: Db, id: number) {
  const [row] = await db.select().from(dataSources).where(eq(dataSources.id, id));
  if (!row) throw new UserError('没有这个数据源');
  if (row.state === 'disabled') throw new UserError(`数据源“${row.name}”已停用，不能用来抓取`);
  return row;
}
