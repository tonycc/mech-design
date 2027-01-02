// 启动时备好知识库。第一次启动时可以从记录文件导入一次，以后以数据库为准，不再读文件

import { type Db, schema, UserError } from '@mech-design/server';
import { errorsIn, listErrors } from './build-library.ts';
import { type Imported, loadLibrary, type Place, refreshTables, replaceLibrary, withRecords } from './commit-records.ts';
import { readLibrary } from './library.ts';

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
    const files = readLibrary(from);
    const errors = errorsIn(files);
    if (errors.length) throw new UserError(`记录文件有 ${errors.length} 处不合格，没有导入：\n${listErrors(errors)}`);
    return db.transaction(async (tx) => {
      const result = await replaceLibrary(tx, { ...files, root: place.root });
      const { records } = await loadLibrary({ db: tx, root: place.root });
      const lost = [...files.records].filter(([key, r]) => JSON.stringify(records.get(key)) !== JSON.stringify(r)).map(([key]) => key);
      if (lost.length || records.size !== files.records.size) throw new Error(`导入后与文件核对不上，没有导入：${lost.slice(0, 5).join('、')}`);
      return result;
    });
  }, 10_000);
