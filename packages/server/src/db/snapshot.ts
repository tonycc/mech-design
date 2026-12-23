import type { Db } from './client.ts';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 一次查询的各条语句只看到同一版知识，中途有导入也不会混进新旧两版 */
export const snapshot = <T>(db: Db, read: (tx: Tx) => Promise<T>) =>
  db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' });
