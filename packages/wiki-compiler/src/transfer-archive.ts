// “记录文件”页：把全部记录下载成一个 .zip，以及比较和导入这样的 .zip

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Handler, schema, UserError } from '@mech-design/server';
import { type Compared, type ComparedRecord, type ExportState, type ImportInput, recordHash } from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { listErrors, tryChanges } from './build-library.ts';
import { commitRecords, loadGood, loadLibrary, type Place, withRecords } from './commit-records.ts';
import { describeChange, namesOf, titleOf } from './describe-record.ts';
import { isOldEntry, type Library, readLibrary, TOP_ENTRIES } from './library.ts';
import { type Changes, recordKey, type StoredRecord } from './records.ts';
import { writeWhole } from './sources/page-fetcher.ts';
import { classify, exportFiles, type FileState, IMPORT } from './transfer-files.ts';

/** 解开后最多多大，免得一个很小的压缩包占满内存 */
const MAX_BYTES = 1024 * 1024 * 1024;

export async function exportArchive(place: Place, { by }: Pick<Handler, 'by'>): Promise<Buffer> {
  const files = exportFiles(await loadLibrary(place));
  if (!files.size) throw new UserError('知识库里还没有记录');
  const data = zipSync(Object.fromEntries([...files].map(([path, content]) => [path, strToU8(content)])));
  await place.db.update(schema.libraryState).set({ exportedAt: sql`now()`, exportedBy: by });
  return Buffer.from(data);
}
export async function exportState({ db }: Pick<Place, 'db'>): Promise<ExportState> {
  const [state] = await db.select({ at: schema.libraryState.exportedAt, by: schema.libraryState.exportedBy }).from(schema.libraryState);
  return { exportedAt: state?.at?.toISOString() ?? null, exportedBy: state?.by ?? null };
}

/** 解开后各文件的内容。重新压缩时常在外面多套一层文件夹，去掉；系统自己加的隐藏文件不算 */
export function unpack(data: Uint8Array): Map<string, Uint8Array> {
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, {
      filter: ({ name, originalSize }) => {
        if (name.endsWith('/') || name.split('/').some((part) => part === '__MACOSX' || (part.startsWith('.') && part !== '..' && part !== '.'))) return false;
        total += originalSize;
        if (total > MAX_BYTES) throw new UserError('文件解开后超过 1 GB，不能导入');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError('打不开这个文件，请选择导出的 .zip 文件');
  }
  let entries = Object.entries(files);
  if (entries.some(([path]) => path.startsWith('/') || path.includes('\\') || path.split('/').some((part) => part === '..' || part === '.' || part === ''))) throw new UserError('文件里的路径不正确，请选择导出的 .zip 文件');
  const known = (path: string) => TOP_ENTRIES.includes(path.split('/')[0]!) || isOldEntry(path.split('/')[0]!);
  const top = entries[0]?.[0].split('/')[0];
  if (!entries.some(([path]) => known(path)) && entries.every(([path]) => path.startsWith(`${top}/`))) entries = entries.map(([path, content]) => [path.slice(top!.length + 1), content]);
  const other = entries.filter(([path]) => !known(path)).map(([path]) => path);
  if (!entries.length || other.length === entries.length) throw new UserError('里面没有记录文件，请选择导出的 .zip 文件');
  if (other.length) throw new UserError(`${other.slice(0, 5).join('、')} 不是记录文件，不会被读取。请移除后再导入`);
  return new Map(entries);
}
function readArchive(data: string): Library {
  const dir = mkdtempSync(join(tmpdir(), 'mech-import-'));
  try {
    for (const [path, content] of unpack(Buffer.from(data, 'base64'))) writeWhole(join(dir, path), Buffer.from(content));
    return readLibrary(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 专利和它的原文须一起换，合成一条 */
const unitOf = ({ kind, id }: StoredRecord) => recordKey(kind === 'text' ? 'patent' : kind, id);
interface Unit { key: string; state: FileState; parts: { now: StoredRecord | undefined; file: StoredRecord }[] }
function combined(states: FileState[]): FileState {
  const own = [...new Set(states.filter((s) => s !== 'same'))];
  if (own.length < 2) return own[0] ?? 'same';
  // 一部分是文件新，一部分是知识库新，不知道以哪个为准
  return own.includes('conflicts') || own.includes('newer') ? 'conflicts' : 'updated';
}
async function unitsOf(place: Place, library: Library, files: Library): Promise<Unit[]> {
  const parts = new Map<string, Awaited<ReturnType<typeof classify>>>();
  for (const p of await classify(place, library, files)) parts.set(unitOf(p.file), [...(parts.get(unitOf(p.file)) ?? []), p]);
  return [...parts].map(([key, own]) => ({ key, state: combined(own.map((p) => p.state)), parts: own.map(({ now, file }) => ({ now, file })) }));
}
const checksumOf = (units: Unit[]) => recordHash(units.filter((u) => u.state !== 'same' && u.state !== 'newer'));
const changesOf = (units: Unit[]): Changes => new Map(units.flatMap((u) => u.parts.map(({ file }) => [recordKey(file.kind, file.id), file] as const)));

function describe({ key, parts }: Unit, library: Library, files: Library): ComparedRecord {
  const names = namesOf({ vocabulary: { structure_terms: [...library.vocabulary.structure_terms, ...files.vocabulary.structure_terms], symptom_tags: [...library.vocabulary.symptom_tags, ...files.vocabulary.symptom_tags] } });
  const main = parts.find((p) => p.file.kind !== 'text') ?? parts[0]!;
  const differences = parts.filter((p) => p === main || main.now).flatMap(({ now, file }) => describeChange(now, file, names).map((d) => (file.kind === 'text' && d.label === '内容' ? { ...d, label: '原文' } : d)));
  return { key, kind: main.file.kind === 'text' ? 'patent' : main.file.kind, recordId: main.file.id, title: titleOf(main.file), differences };
}

/** 与知识库比较，不改动。文件有错的只列出错在哪里 */
export async function compareArchive(place: Place, data: string): Promise<Compared> {
  const files = readArchive(data);
  const problems = files.issues.filter((i) => i.level === 'error');
  if (problems.length) return { errors: problems.map(({ where, message }) => ({ where, message })) };
  if (!files.records.size) throw new UserError('里面没有记录文件，请选择导出的 .zip 文件');
  const library = await loadGood(place);
  const units = await unitsOf(place, library, files);
  const errors = tryChanges(library, changesOf(units.filter((u) => u.state !== 'same' && u.state !== 'newer')));
  if (errors.length) return { errors: errors.map(({ where, message }) => ({ where, message })) };
  const list = (state: FileState) => units.filter((u) => u.state === state).map((u) => describe(u, library, files));
  const count = (state: FileState) => units.filter((u) => u.state === state).length;
  const inFiles = new Set(units.map((u) => u.key));
  return {
    errors: null, added: list('added'), updated: list('updated'), conflicts: list('conflicts'), newer: count('newer'), same: count('same'),
    missing: new Set([...library.records.values()].map(unitOf).filter((key) => !inFiles.has(key))).size, checksum: checksumOf(units),
  };
}

/** 按页面上的选择导入，立即生效。比较以后又有变化的不导入 */
export const importArchive = (place: Place, { data, checksum, choices }: ImportInput, { by }: Pick<Handler, 'by'>): Promise<{ imported: number }> =>
  withRecords(place.db, async (alive) => {
    const files = readArchive(data);
    if (files.issues.some((i) => i.level === 'error')) throw new UserError('文件有不合格的地方，没有导入。请重新选择文件');
    const library = await loadGood(place);
    const units = await unitsOf(place, library, files);
    if (checksumOf(units) !== checksum) throw new UserError('比较以后，知识库又有改动，没有导入。请重新比较');
    const conflicts = units.filter((u) => u.state === 'conflicts');
    if (conflicts.some((u) => !choices[u.key])) throw new UserError('还有冲突没有选以哪个为准，没有导入');
    const chosen = units.filter((u) => u.state === 'added' || u.state === 'updated' || (u.state === 'conflicts' && choices[u.key] === 'file'));
    if (!chosen.length) throw new UserError('没有要导入的内容');
    const changes = changesOf(chosen);
    const errors = tryChanges(library, changes);
    if (errors.length) throw new UserError(`这样选以后有 ${errors.length} 处不合格，没有导入：\n${listErrors(errors)}`);
    await commitRecords({ ...place, alive }, library, changes, { action: IMPORT, by, words: { action: '导入', untouched: '记录没有改动' } });
    return { imported: chosen.length };
  }, 10_000);
