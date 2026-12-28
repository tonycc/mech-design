// 启动时备好知识库。以前的版本把知识存在 records/ 的文件里，第一次启动时导入一次，以后以数据库为准，不再读这些文件

import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { collectionSchema, type Db, schema, UserError } from '@mech-design/server';
import { sql } from 'drizzle-orm';
import { errorsIn, listErrors } from './build-library.ts';
import { type Imported, loadLibrary, type Place, refreshTables, replaceLibrary, withRecords } from './commit-records.ts';
import { readLibrary } from './library.ts';
import { writeWhole } from './sources/page-fetcher.ts';

export const isOpened = async (db: Db): Promise<boolean> => (await db.$count(schema.libraryState)) > 0;

/** 有问题时抛出 UserError，不能启动。from 是第一次导入时读哪个目录；返回第一次导入的结果，以前导入过的返回 null */
export const openLibrary = (place: Place, from = place.root): Promise<Imported | null> =>
  withRecords(place.db, async () => {
    const { db } = place;
    if (await isOpened(db)) {
      const errors = errorsIn(await loadLibrary(place));
      if (errors.length) throw new UserError(`现有记录按这一版的规则有 ${errors.length} 处不合格：\n${listErrors(errors)}`);
      await refreshTables(place);
      return null;
    }
    await undoUnfinished(place);
    const files = readLibrary(from);
    const errors = errorsIn(files);
    if (errors.length) throw new UserError(`记录文件有 ${errors.length} 处不合格，没有导入：\n${listErrors(errors)}`);
    if (!files.records.size && ((await db.$count(schema.patentDocuments)) || (await db.$count(schema.designKnowledge)))) throw new UserError(`数据库里有内容，${from} 里却没有记录文件，没有导入。请确认知识文件所在的目录没有放错`);
    return db.transaction(async (tx) => {
      const result = await replaceLibrary(tx, { ...files, root: place.root });
      const { records } = await loadLibrary({ db: tx, root: place.root });
      const lost = [...files.records].filter(([key, r]) => JSON.stringify(records.get(key)) !== JSON.stringify(r)).map(([key]) => key);
      if (lost.length || records.size !== files.records.size) throw new Error(`导入后与文件核对不上，没有导入：${lost.slice(0, 5).join('、')}`);
      return result;
    });
  }, 10_000);

/** 文件名逐字相同才算有：有的文件系统不分大小写 */
const contentOf = (path: string) => (existsSync(path) && readdirSync(dirname(path)).some((n) => n.normalize('NFC') === basename(path).normalize('NFC')) ? readFileSync(path, 'utf8') : null);

/** 以前的版本写文件写到一半时停下的，那次没有生效，导入前换回原来的内容 */
async function undoUnfinished({ db, root }: Place): Promise<void> {
  const { rows } = await db.execute<{ found: boolean }>(sql`select to_regclass('records_commits') is not null as found`);
  if (!rows[0]!.found) return;
  const { recordsCommits } = collectionSchema;
  const [open] = await db.select().from(recordsCommits);
  if (!open) return;
  const files = open.files.map((f) => ({ ...f, path: join(root, f.file) }));
  const edited = files.filter((f) => ![f.before, f.after].includes(contentOf(f.path)));
  if (edited.length) throw new UserError(`${edited.map((f) => f.file).join('、')} 上次没有写完，之后又有人改过，不知道以哪个为准，没有导入。请装回以前的版本，按提示处理好再升级`);
  for (const { path } of files) rmSync(`${path}.part`, { force: true });
  for (const { path, before } of files) if (before === null) rmSync(path, { force: true });
  for (const { path, before } of files) if (before !== null) writeWhole(path, before);
  // 空目录会被当成缺了记录
  for (const { path, before } of files) {
    for (let dir = dirname(path); before === null && dir !== root && existsSync(dir) && !readdirSync(dir).length; dir = dirname(dir)) rmdirSync(dir);
  }
  await db.delete(recordsCommits);
}
