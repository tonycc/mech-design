// 把知识库导出成文件，和把文件导入现有的知识库。导入只增改，不因为文件里没有就删除

import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { schema, UserError } from '@mech-design/server';
import type { PatentRecord, Vocabulary } from '@mech-design/shared';
import { desc, eq } from 'drizzle-orm';
import { stringify } from 'yaml';
import { fileOf, listErrors, mustPass } from './build-library.ts';
import { commitRecords, loadGood, type Place, withRecords } from './commit-records.ts';
import { type Library, readLibrary } from './library.ts';
import { type Changes, recordKey, sameRecord, type StoredRecord } from './records.ts';
import { writeWhole } from './sources/page-fetcher.ts';

/** 真实专利样板只放在本机的 private/samples，不进 Git；没有这个目录时按没有样板处理 */
export const samplesIn = (root: string): string => join(root, 'private/samples');

const yaml = (content: object) => stringify(content, { lineWidth: 0 });
/** 全部记录写成文件是什么样子：路径 → 内容。读回来与知识库相同 */
export function exportFiles({ records }: Library): Map<string, string> {
  const files = new Map<string, string>();
  const lists = new Map<string, Record<string, object[]>>();
  const add = (path: string, list: string, content: object) => {
    const file = lists.get(path) ?? {};
    lists.set(path, { ...file, [list]: [...(file[list] ?? []), content] });
  };
  for (const record of records.values()) {
    const { kind, id, content } = record;
    const path = fileOf(record);
    if (kind === 'knowledge') add(path, 'knowledge', content);
    else if (kind === 'reference') add(path, 'references', content);
    else if (kind === 'family') files.set(`${path}/family.yaml`, yaml(content));
    else if (kind === 'text') {
      const patent = records.get(recordKey('patent', id));
      if (patent) files.set(`${dirname(fileOf(patent as StoredRecord & { content: PatentRecord }))}/${path}`, `${JSON.stringify(content, null, 1)}\n`);
    } else files.set(path, yaml(content));
  }
  for (const [path, file] of lists) files.set(path, yaml({ references: [], knowledge: [], ...file }));
  return files;
}
/** 写进一个空目录，返回写了几个文件 */
export function writeExport(library: Library, to: string): number {
  if (existsSync(to) && readdirSync(to).some((n) => n !== '.DS_Store')) throw new UserError(`${to} 里已有内容，没有导出。请另选一个空目录`);
  const files = exportFiles(library);
  for (const [path, content] of files) writeWhole(join(to, path), content);
  return files.size;
}

/** 文件与知识库里的不同之处 */
export interface FileComparison {
  added: StoredRecord[];
  /** 上次导入以后，只有文件改过 */
  updated: StoredRecord[];
  /** 上次导入以后，知识库里也改过（或删掉了），或不是导入的：不知道以哪个为准 */
  conflicts: StoredRecord[];
  /** 文件没有变，知识库里的更新，不动 */
  newer: number;
  same: number;
  /** 知识库里有，文件里没有，不删 */
  missing: number;
}
export const IMPORT = '导入';
/** 每条上次导入的内容 */
async function lastImported({ db }: Pick<Place, 'db'>): Promise<Map<string, StoredRecord>> {
  const { libraryHistory: h } = schema;
  const rows = await db.selectDistinctOn([h.kind, h.recordId], { kind: h.kind, id: h.recordId, content: h.content }).from(h).where(eq(h.action, IMPORT)).orderBy(h.kind, h.recordId, desc(h.id));
  const last = new Map(rows.flatMap((r) => (r.content ? [[recordKey(r.kind, r.id), { ...r, content: r.content }] as const] : [])));
  // 用语表导入的是合并后的内容，带着知识库里改过的；文件里各条怎么写的，看最近一次由导入改动它是改成什么样
  const revisions = await db.select({ kind: h.kind, id: h.recordId, content: h.content, action: h.action }).from(h).where(eq(h.kind, 'vocabulary')).orderBy(h.id);
  for (const [key, record] of last) {
    if (record.kind !== 'vocabulary') continue;
    const lists = { structure_terms: new Map<string, { id: string }>(), symptom_tags: new Map<string, { id: string }>() };
    let before: Partial<Vocabulary> = {};
    for (const r of revisions.filter((x) => x.id === record.id)) {
      const now = (r.content ?? {}) as Partial<Vocabulary>;
      for (const name of ['structure_terms', 'symptom_tags'] as const) {
        if (r.action !== IMPORT) continue;
        const old = new Map((before[name] ?? []).map((t) => [t.id, t]));
        for (const t of now[name] ?? []) if (!isDeepStrictEqual(old.get(t.id), t)) lists[name].set(t.id, t);
      }
      before = now;
    }
    last.set(key, { ...record, content: { structure_terms: [...lists.structure_terms.values()], symptom_tags: [...lists.symptom_tags.values()] } });
  }
  return last;
}
/** 一条记录在文件和知识库里各是什么情况，含义见 FileComparison */
export type FileState = 'added' | 'updated' | 'conflicts' | 'newer' | 'same';
/** 全库的标准用语是一条记录，按其中的每条用语分别比：文件里没有的保留，只有同一编号两边都改过的才是冲突。返回合并后的样子 */
function classifyVocabulary(now: StoredRecord, last: StoredRecord | undefined, file: StoredRecord): { state: FileState; file: StoredRecord } {
  let conflict = false;
  let kept = false;
  const merge = <T extends { id: string }>(of: (v: Vocabulary) => T[]): T[] => {
    const [ours, before, theirs] = [now, last, file].map((r) => new Map((r ? of(r.content as Vocabulary) : []).map((t) => [t.id, t]))) as [Map<string, T>, Map<string, T>, Map<string, T>];
    for (const [id, t] of theirs) {
      const own = ours.get(id);
      if (own && isDeepStrictEqual(own, t)) continue;
      if (own && isDeepStrictEqual(before.get(id), t)) { kept = true; continue; }
      if (own && !isDeepStrictEqual(before.get(id), own)) conflict = true;
      ours.set(id, t);
    }
    return [...ours.values()];
  };
  const merged: StoredRecord = { ...file, content: { structure_terms: merge((v) => v.structure_terms), symptom_tags: merge((v) => v.symptom_tags) } };
  return { state: conflict ? 'conflicts' : !sameRecord(now, merged) ? 'updated' : kept ? 'newer' : 'same', file: merged };
}
export async function classify(place: Place, library: Library, files: Library): Promise<{ state: FileState; now: StoredRecord | undefined; file: StoredRecord }[]> {
  const base = await lastImported(place);
  return [...files.records].map(([key, file]) => {
    const [now, last] = [library.records.get(key), base.get(key)];
    if (file.kind === 'vocabulary' && now) return { now, ...classifyVocabulary(now, last, file) };
    const state: FileState = sameRecord(now, file) ? 'same' : sameRecord(last, file) ? 'newer' : !now && !last ? 'added' : now && last && sameRecord(last, now) ? 'updated' : 'conflicts';
    return { state, now, file };
  });
}
export async function compareFiles(place: Place, library: Library, files: Library): Promise<FileComparison> {
  const found = await classify(place, library, files);
  const list = (state: FileState) => found.filter((f) => f.state === state).map((f) => f.file);
  return { added: list('added'), updated: list('updated'), conflicts: list('conflicts'), newer: list('newer').length, same: list('same').length, missing: [...library.records.keys()].filter((k) => !files.records.has(k)).length };
}

/** 把一个目录里的文件导入。有冲突的，overwrite 为真才以文件为准，否则一条也不导入 */
export const importFiles = (place: Place, from: string, { overwrite = false, by }: { overwrite?: boolean; by?: string } = {}): Promise<FileComparison & { imported: boolean }> =>
  withRecords(place.db, async (alive) => {
    const files = readLibrary(from);
    const errors = files.issues.filter((i) => i.level === 'error');
    if (errors.length) throw new UserError(`文件有 ${errors.length} 处不合格，没有导入：\n${listErrors(errors)}`);
    if (!files.records.size) throw new UserError(`${from} 里没有记录文件`);
    const library = await loadGood(place);
    const found = await compareFiles(place, library, files);
    if (found.conflicts.length && !overwrite) return { ...found, imported: false };
    const changes: Changes = new Map([...found.added, ...found.updated, ...found.conflicts].map((r) => [recordKey(r.kind, r.id), r]));
    mustPass(library, changes);
    await commitRecords({ ...place, alive }, library, changes, { action: IMPORT, by, words: { action: '导入', untouched: '记录没有改动' } });
    return { ...found, imported: true };
  }, 10_000);
