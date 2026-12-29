// 从备份恢复数据库和原件；以前版本的备份另有知识文件。先核对备份是完整的，再改动；升级没有成功要退回时也用它
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { collectionSchema, connect, type Db, isNewer, schema, UserError } from '@mech-design/server';
import { isNotNull, sql } from 'drizzle-orm';
import { type BackupFile, claimPlace, databaseName, DUMP, hashFile, listBackups, listFiles, type Manifest, needRestoreSpace, poolPath, readManifest, runPg } from './backup.ts';
import { errorsIn } from './build-library.ts';
import { loadLibrary } from './commit-records.ts';
import { knowledgeHash } from './content-hash.ts';
import { readLibrary } from './library.ts';

const some = (names: string[]) => `${names.slice(0, 5).join('、')}${names.length > 5 ? ` 等 ${names.length} 个` : ''}`;

/** 核对备份里的每个文件都在、内容没有变，并且这一版程序能用。不改动任何东西 */
export async function checkBackup(dir: string, name: string): Promise<Manifest> {
  if (!listBackups(dir).includes(name)) throw new UserError(`没有备份 ${name}`);
  const manifest = readManifest(dir, name);
  if (isNewer(manifest.migrations)) throw new UserError(`备份 ${name} 来自更新的版本 ${manifest.version}，请用那一版或更新的安装脚本恢复`);
  const bad: string[] = [];
  const same = async (path: string, sha256: string) => existsSync(path) && (await hashFile(path)).sha256 === sha256;
  if (!(await same(join(dir, name, DUMP), manifest.database.sha256))) bad.push(DUMP);
  for (const f of manifest.files) if (!(await same(poolPath(dir, f.sha256), f.sha256))) bad.push(f.path);
  if (bad.length) throw new UserError(`备份 ${name} 不完整，缺少或损坏：${some(bad)}`);
  return manifest;
}

/** 先恢复到另一个库，成功后再换上，中途出错时原来的库不变 */
async function restoreDatabase(url: string, dump: string, root: string): Promise<void> {
  const target = databaseName(url);
  const at = (name: string) => Object.assign(new URL(url), { pathname: `/${encodeURIComponent(name)}` }).href;
  const temporary = `${target}_restoring`;
  const [a, b] = [sql.identifier(temporary), sql.identifier(target)];
  const { db, close } = connect(at('postgres'));
  try {
    await db.execute(sql`drop database if exists ${a} with (force)`);
    await needRestoreSpace(db, target, root);
    await db.execute(sql`create database ${a} template template0`);
    const { child, finished } = runPg('pg_restore', ['--exit-on-error', '--no-owner', '--dbname', temporary], at(temporary));
    child.stdout.resume();
    // 提前退出时以退出原因为准
    await pipeline(createReadStream(dump), child.stdin).catch(() => {});
    await finished;
    await db.execute(sql`drop database if exists ${b} with (force)`);
    await db.execute(sql`alter database ${a} rename to ${b}`);
  } finally {
    await close();
  }
}

/** 多出来的文件移到这里，供人查看；不进 Git，也不当作知识读取 */
const EXTRA = 'private/before-restore';

/** 空目录会被当成缺了记录 */
async function removeEmpty(path: string, top = true): Promise<void> {
  for (const e of await readdir(path, { withFileTypes: true })) if (e.isDirectory()) await removeEmpty(join(path, e.name), false);
  if (!top && !(await readdir(path)).length) await rmdir(path);
}

/** 让目录里的文件与备份时完全相同，多出来的移走 */
async function restoreFiles(dir: string, files: BackupFile[], prefix: string, root: string): Promise<void> {
  const wanted = files.filter((f) => f.path.startsWith(prefix)).map((f) => ({ ...f, path: f.path.slice(prefix.length) }));
  const kept = new Set(wanted.map((f) => f.path));
  for (const path of listFiles(root)) {
    if (kept.has(path) || path.startsWith('private/')) continue;
    const extra = join(root, EXTRA, path);
    await mkdir(dirname(extra), { recursive: true });
    await rename(join(root, path), extra);
  }
  if (existsSync(root)) await removeEmpty(root);
  for (const { path, sha256 } of wanted) {
    const target = join(root, path);
    if (existsSync(target) && (await hashFile(target)).sha256 === sha256) continue;
    await mkdir(dirname(target), { recursive: true });
    await copyFile(poolPath(dir, sha256), `${target}.part`);
    await rename(`${target}.part`, target);
  }
}

export interface RestoreResult { patents: number; knowledge: number; originals: number; notes: string[] }

/** 恢复后核对：查询用的表与记录（以前的版本是记录文件）对得上，登记过的原件都在、校验值一致。对不上的只可能是备份时就这样，写明但不算恢复失败 */
async function verify(db: Db, root: string): Promise<RestoreResult> {
  const notes: string[] = [];
  // 以前的版本备份的，记录还在文件里，启动时再导入数据库
  const { rows: [state] } = await db.execute<{ found: boolean }>(sql`select to_regclass('library_state') is not null as found`);
  const inDatabase = state!.found && (await db.$count(schema.libraryState)) > 0;
  const library = inDatabase ? await loadLibrary({ db, root }) : readLibrary(root);
  const errors = errorsIn(library);
  if (errors.length) notes.push(`记录有 ${errors.length} 处不合格：${some(errors.map((e) => e.where))}`);
  const patents = library.families.flatMap((f) => f.patents.map((p) => p.record.doc_id));
  const knowledge = new Map(library.knowledge.map((k) => [k.record.record_id, knowledgeHash(library, k.record)]));
  const inDb = new Set((await db.select({ id: schema.patentDocuments.docId }).from(schema.patentDocuments)).map((r) => r.id));
  const rows = new Map((await db.select({ id: schema.designKnowledge.recordId, hash: schema.designKnowledge.contentHash }).from(schema.designKnowledge)).map((r) => [r.id, r.hash]));
  const differ = [
    ...patents.filter((id) => !inDb.has(id)), ...[...inDb].filter((id) => !patents.includes(id)),
    ...[...knowledge].filter(([id, hash]) => rows.get(id) !== hash).map(([id]) => id), ...[...rows.keys()].filter((id) => !knowledge.has(id)),
  ];
  if (differ.length) notes.push(`${inDatabase ? '备份时查询用的内容与记录不一致，启动时会重新整理' : '备份时有改动还没有发布，启动时会补上'}：${some(differ)}`);
  if (inDatabase) await db.update(schema.libraryState).set({ rules: '' });
  const { patentPdfs, rawFiles, uploadedFiles } = collectionSchema;
  // 升级没有成功时，用新版恢复升级前的备份，那时还没有这张表
  const { rows: [pdfs] } = await db.execute<{ found: boolean }>(sql`select to_regclass('patent_pdfs') is not null as found`);
  const originals = new Map([
    ...(await db.select({ path: rawFiles.path, sha256: rawFiles.sha256 }).from(rawFiles)),
    ...(pdfs!.found ? await db.select({ path: patentPdfs.path, sha256: sql<string>`${patentPdfs.sha256}` }).from(patentPdfs).where(isNotNull(patentPdfs.path)) : []),
    ...(await db.select({ path: uploadedFiles.path, sha256: uploadedFiles.sha256 }).from(uploadedFiles).where(isNotNull(uploadedFiles.path))),
  ].map((r) => [r.path!, r.sha256]));
  const lost: string[] = [];
  for (const [path, sha256] of originals) if (!existsSync(join(root, path)) || (await hashFile(join(root, path))).sha256 !== sha256) lost.push(path);
  if (lost.length) notes.push(`这些原件备份时就已经缺少或变了：${some(lost)}`);
  return { patents: patents.length, knowledge: knowledge.size, originals: originals.size - lost.length, notes };
}

/** 须先停下门户和后台任务。可以重复运行 */
export async function restoreBackup({ dir, name, root, certs, databaseUrl, owner }: { dir: string; owner: string; name: string; root: string; certs?: string | undefined; databaseUrl: string }): Promise<RestoreResult> {
  const { files } = await checkBackup(dir, name);
  await restoreDatabase(databaseUrl, join(dir, name, DUMP), root);
  await restoreFiles(dir, files, 'library/', root);
  if (certs) {
    for (const f of listFiles(certs)) await rm(join(certs, f), { force: true });
    await restoreFiles(dir, files, 'certs/', certs);
  }
  // 以后由这套环境往这里备份
  await claimPlace({ dir, owner });
  const { db, close } = connect(databaseUrl);
  try {
    return await verify(db, root);
  } finally {
    await close();
  }
}
