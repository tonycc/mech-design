// 数据库里的一条条记录，和对它们的一批改动。怎样整理成 Library 见 build-library.ts，怎样存取见 record-store.ts

import { isDeepStrictEqual } from 'node:util';
import type { RecordKind } from '@mech-design/server';

/** 跨品类通用知识的 domain_id，也是它在文件里的目录名 */
export const COMMON = 'common';

export type { RecordKind };
/** 内容与导出的文件里写的相同。记录整条替换，不就地修改 */
export interface StoredRecord {
  kind: RecordKind;
  /** 同一类里不重复：品类、家族、专利、设计知识、出处的编号；原文用专利编号；采集记录用“品类/部位/国家” */
  id: string;
  domainId: string;
  content: object;
}
/** 键见 recordKey；null 表示删除 */
export type Changes = Map<string, StoredRecord | null>;

export const recordKey = (kind: RecordKind, id: string) => `${kind}/${id}`;
/** 去掉没有值的栏，与存进数据库再读出来的相同 */
export const plain = <T extends object>(content: T): T => JSON.parse(JSON.stringify(content)) as T;
export const sameRecord = (a: StoredRecord | undefined, b: StoredRecord) => a !== undefined && a.domainId === b.domainId && isDeepStrictEqual(a.content, b.content);

type Known = { records: ReadonlyMap<string, StoredRecord> };
/** 记下一条改动。与现在相同的不算；以前记下的同一条以这次为准 */
export function change(changes: Changes, { records }: Known, { kind, id, domainId, content }: StoredRecord): void {
  const next: StoredRecord = { kind, id, domainId, content: plain(content) };
  if (sameRecord(records.get(recordKey(kind, id)), next)) changes.delete(recordKey(kind, id));
  else changes.set(recordKey(kind, id), next);
}
export function remove(changes: Changes, { records }: Known, kind: RecordKind, id: string): void {
  if (records.has(recordKey(kind, id))) changes.set(recordKey(kind, id), null);
  else changes.delete(recordKey(kind, id));
}
/** 这一批改动做完以后的内容，没有时为 undefined */
export const contentAfter = <T extends object>(changes: Changes, { records }: Known, kind: RecordKind, id: string): T | undefined => {
  const key = recordKey(kind, id);
  return (changes.has(key) ? changes.get(key) : records.get(key))?.content as T | undefined;
};
