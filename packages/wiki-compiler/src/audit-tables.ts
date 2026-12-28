// 定期核对：查询用的各表须与由记录重新整理出来的完全相同

import { schema, UserError } from '@mech-design/server';
import { getTableName, sql } from 'drizzle-orm';
import { loadLibrary, type Place, withRecords } from './commit-records.ts';
import { deriveTables, type Tx } from './sync-index.ts';

const { domainVocabularies, patentDocuments, patentRights, patentClaims, patentCoverage, designKnowledge, wikiPages, libraryState } = schema;
const TABLES = [
  ['品类与用语', domainVocabularies], ['专利', patentDocuments], ['法律状态', patentRights], ['权利要求', patentClaims],
  ['采集记录', patentCoverage], ['设计知识', designKnowledge], ['Wiki 页面', wikiPages],
] as const;
async function sums(tx: Tx): Promise<string[]> {
  const found: string[] = [];
  for (const [, table] of TABLES) {
    const { rows } = await tx.execute<{ sum: string | null }>(sql`select md5(string_agg(md5(t::text), '' order by md5(t::text))) as sum from ${sql.identifier(getTableName(table))} t`);
    found.push(rows[0]!.sum ?? '');
  }
  return found;
}
class Undo extends Error {}

/** 不一致时抛出 UserError，列入待办，并让下次启动时重新整理 */
export const auditTables = (place: Place): Promise<void> =>
  withRecords(place.db, async () => {
    const { db } = place;
    let wrong: string[] = [];
    await db.transaction(async (tx) => {
      const before = await sums(tx);
      await deriveTables(tx, await loadLibrary({ db: tx, root: place.root }));
      const after = await sums(tx);
      wrong = TABLES.flatMap(([name], i) => (before[i] === after[i] ? [] : [name]));
      throw new Undo();
    }).catch((e: unknown) => { if (!(e instanceof Undo)) throw e; });
    if (!wrong.length) return;
    await db.update(libraryState).set({ rules: '' });
    throw new UserError(`${wrong.join('、')}的查询内容与记录不一致，查到的可能不对。记录本身没有受影响，请重新启动门户，启动时会按记录重新整理`);
  });
