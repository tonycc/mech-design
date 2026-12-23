import { type DataSourceInput, fetchBlocker } from '@mech-design/shared';
import { asc, DrizzleQueryError, eq } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { dataSources } from './collection-schema.ts';

type Row = typeof dataSources.$inferSelect;
const keyReady = (name: string | null) => name !== null && Boolean(process.env[name]);
/** 只告诉页面密钥有没有设置，不返回密钥 */
const describe = (row: Row) => ({ ...row, keyReady: keyReady(row.keyVariable) });

export async function listDataSources(db: Db) {
  return (await db.select().from(dataSources).orderBy(asc(dataSources.id))).map(describe);
}

const uniqueName = async <T>(name: string, save: () => Promise<T>): Promise<T> => {
  try {
    return await save();
  } catch (e) {
    const cause = e instanceof DrizzleQueryError ? (e.cause as { code?: string; constraint?: string } | undefined) : undefined;
    if (cause?.code === '23505' && cause.constraint === 'data_source_name_unique') throw new UserError(`已有名为“${name}”的数据源，请换一个名称`);
    throw e;
  }
};

export async function createDataSource(db: Db, input: DataSourceInput) {
  const [row] = await uniqueName(input.name, () => db.insert(dataSources).values(input).returning());
  return describe(row!);
}

/** 没有这个数据源时返回 null */
export async function updateDataSource(db: Db, id: number, input: DataSourceInput) {
  const [row] = await uniqueName(input.name, () => db.update(dataSources).set(input).where(eq(dataSources.id, id)).returning());
  return row ? describe(row) : null;
}

/** 抓取前必须经过这里：待确认、已停用和不用于抓取的数据源一律拒绝 */
export async function requireFetchSource(db: Db, id: number) {
  const [row] = await db.select().from(dataSources).where(eq(dataSources.id, id));
  if (!row) throw new UserError('没有这个数据源');
  const problem = fetchBlocker(row, keyReady(row.keyVariable));
  if (problem) throw new UserError(`数据源“${row.name}”${problem}`);
  return row;
}
