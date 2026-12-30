// 列表的分页

import { PAGE_SIZE, pageOf } from '@mech-design/shared/page';
import type { Db } from './client.ts';
import { snapshot, type Tx } from './snapshot.ts';

/** 读一页；超出范围的读最后一页 */
export const readPage = <T>(db: Db, wanted: unknown, count: (tx: Tx) => Promise<number>, read: (tx: Tx, limit: number, offset: number) => Promise<T[]>) =>
  snapshot(db, async (tx) => {
    const total = await count(tx);
    const page = pageOf(total, wanted);
    return { total, page, rows: await read(tx, PAGE_SIZE, (page - 1) * PAGE_SIZE) };
  });
