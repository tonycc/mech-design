// 每天备份：数据库（含全部知识和修改历史）、原件、证书和设置（含主密钥）。内容相同的文件只存一份，清单里写明每个文件的校验值
//   files/ab/ab12…            各次备份共用的文件，以校验值为名
//   20261228-020005/          一次备份：manifest.json、database.dump、settings.env
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, open, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { appliedMigrations, type Applied, BusyError, type Db, holdLock, UserError } from '@mech-design/server';
import { sql } from 'drizzle-orm';

export interface BackupPlace {
  /** 存放各次备份的目录 */
  dir: string;
  /** 证书目录，没有就不备份 */
  certs?: string | undefined;
  databaseUrl: string;
  keepDays: number;
  /** 这套环境的标识。从备份恢复出另一套时，两套不能往同一处备份 */
  owner: string;
  /** 恢复时要沿用的设置，含主密钥 */
  settings: Record<string, string>;
  /** 程序版本 */
  version: string;
}
export interface BackupFile { path: string; sha256: string; size: number }
export interface Manifest {
  format: 1;
  version: string;
  migrations: Applied;
  database: { sha256: string; size: number };
  /** library/ 和 certs/ 开头 */
  files: BackupFile[];
}
interface Place { db: Db; root: string; place: BackupPlace }

const NAME = /^\d{8}-\d{6}$/;
export const DUMP = 'database.dump';
const RAW = /^library\/(common|domains\/[^/]+)\/raw\//;
/** 备份以后至少给硬盘留这么多，免得写满后数据库也停下 */
const SPARE = 1024 ** 3;
/** 每天从几点开始备份 */
const HOUR = 2;
const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

export const poolPath = (dir: string, sha256: string) => join(dir, 'files', sha256.slice(0, 2), sha256);
const two = (n: number) => String(n).padStart(2, '0');
const nameOf = (d: Date) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

/** 已完成的备份，旧的在前。没有做完的目录名带 .part，不算 */
export function listBackups(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => NAME.test(n)).sort();
  } catch (e) {
    throw new UserError(`备份位置读不到（${code(e)}），请检查它是否存在，以及硬盘或网络存储是否连着`);
  }
}
export const readManifest = (dir: string, name: string): Manifest => {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, name, 'manifest.json'), 'utf8')) as Manifest;
  } catch {
    throw new UserError(`备份 ${name} 的清单读不出来`);
  }
  if (manifest.format !== 1) throw new UserError(`备份 ${name} 来自更新的版本，这一版程序不认识`);
  return manifest;
};

/** 目录里的全部文件，用 / 分隔的相对路径；正在写入的不算 */
export function listFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.endsWith('.part'))
    .map((e) => relative(root, join(e.parentPath, e.name)).split(sep).join('/')).sort();
}

export async function hashFile(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { sha256: hash.digest('hex'), size };
}
const sync = async (path: string) => {
  const file = await open(path, 'r+');
  await file.sync().finally(() => file.close());
};

class NoSpace extends UserError {
  constructor() { super('备份位置的硬盘满了，没有备份成功。请清理硬盘，或在服务器上运行 mech-design backup-dir <目录> 换一个备份位置'); }
}
const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
async function needSpace(dir: string, bytes: number): Promise<void> {
  const { bavail, bsize } = await statfs(dir);
  if (bavail * bsize < bytes + SPARE) throw new NoSpace();
}
const databaseSize = async (db: Db) => Number((await db.execute<{ bytes: string }>(sql`select pg_database_size(current_database()) as bytes`)).rows[0]!.bytes);
/** 恢复时先建一个新库再换上，数据所在的硬盘要放得下两份。升级前也先看，免得退不回来。name 为现在的库，可以没有 */
export async function needRestoreSpace(db: Db, name: string, root: string): Promise<void> {
  const { rows: [now] } = await db.execute<{ bytes: string }>(sql`select pg_database_size(datname) as bytes from pg_database where datname = ${name}`);
  const [bytes, { bavail, bsize }] = [Number(now?.bytes ?? 0), await statfs(root)];
  const lacking = bytes * 1.2 + SPARE - bavail * bsize;
  if (lacking > 0) throw new UserError(`数据所在的硬盘空间不够，退回或恢复时放不下数据库，还差 ${gb(lacking)} GB`);
}

/** 存入共用的文件。已有的重新核对，坏了的换掉。清单以复制后的内容为准；复制时又变了的再来一次 */
async function store(dir: string, source: string, path: string): Promise<BackupFile> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = await hashFile(source);
    const target = poolPath(dir, found.sha256);
    if (existsSync(target) && (await hashFile(target)).sha256 === found.sha256) return { path, ...found };
    await needSpace(dir, found.size);
    await mkdir(dirname(target), { recursive: true });
    const part = `${target}.part`;
    await copyFile(source, part);
    // 原文件只读时，副本也只读，写不进去
    await chmod(part, 0o600);
    await sync(part);
    if ((await hashFile(part)).sha256 === found.sha256) {
      await rename(part, target);
      return { path, ...found };
    }
    await rm(part, { force: true });
  }
  throw new UserError(`${path} 复制后内容不一致，没有备份成功。请检查备份位置的硬盘`);
}

export const databaseName = (url: string): string => decodeURIComponent(new URL(url).pathname.slice(1));
/** 运行 pg_dump 或 pg_restore；连接信息只从环境变量传入，不出现在进程列表里 */
export function runPg(program: 'pg_dump' | 'pg_restore', args: string[], url: string) {
  const { hostname, port, username, password } = new URL(url);
  const child = spawn(program, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, PGHOST: decodeURIComponent(hostname), PGPORT: port || '5432', PGUSER: decodeURIComponent(username), PGPASSWORD: decodeURIComponent(password), PGDATABASE: databaseName(url) },
  });
  let problem = '';
  child.stderr.on('data', (d: Buffer) => { problem = (problem + d.toString()).slice(-2000); });
  // 提前退出时写不进去，原因看退出状态
  child.stdin.on('error', () => {});
  const finished = new Promise<void>((resolve, reject) => {
    child.on('error', (e) => reject(new UserError(`运行不了 ${program}：${e.message}`)));
    child.on('close', (status) => (status === 0 ? resolve() : reject(new UserError(`${program} 没有成功：${problem.trim() || `退出状态 ${status}`}`))));
  });
  finished.catch(() => {});
  return { child, finished };
}

async function dump(url: string, path: string): Promise<Manifest['database']> {
  const { child, finished } = runPg('pg_dump', ['--format=custom', '--no-owner'], url);
  child.stdin.end();
  const hash = createHash('sha256');
  let size = 0;
  const count = new Transform({ transform(chunk: Buffer, _, done) { hash.update(chunk); size += chunk.length; done(null, chunk); } });
  await pipeline(child.stdout, count, createWriteStream(path));
  await finished;
  await sync(path);
  return { sha256: hash.digest('hex'), size };
}

/** 备份一次，返回名称。不写数据库，也不要求表结构是最新的：升级以前用新版程序备份旧版的数据。waitMs 为抓取或改动记录正在进行时最多等多久 */
export async function takeBackup({ db, root, place }: Place, waitMs = 0): Promise<string> {
  const { dir } = place;
  try {
    return await holdLock(db, 'backup', async (alive) => {
      await checkOwner(place);
      const run = () => copyAll({ db, root, place }, alive, waitMs);
      const name = await run().catch(async (e: unknown) => {
        if (!(e instanceof NoSpace) && code(e) !== 'ENOSPC') throw e;
        // 腾出超过保留天数的和没有用到的，再试一次
        await prune(dir, place.keepDays);
        return run();
      });
      // 备份已经做好，旧的没有清理掉不算失败，由 backupIfDue 列入待办
      await prune(dir, place.keepDays).catch((e: Error) => console.error(e.message));
      return name;
    });
  } catch (e) {
    throw explain(e);
  }
}

/** 文件读写出错时写明原因和下一步 */
function explain(e: unknown): unknown {
  if (e instanceof UserError || !code(e)) return e;
  if (code(e) === 'ENOSPC') return new NoSpace();
  if (['EACCES', 'EPERM', 'EROFS'].includes(code(e)!)) return new UserError(`${(e as NodeJS.ErrnoException).path ?? '备份位置'} 不能读写。备份位置是网络存储的，请确认已经连上，再在服务器上运行 mech-design backup-dir`);
  return new UserError(`没有备份成功：${(e as Error).message}`);
}

/** 备份位置归哪套环境用。没有写明的归第一个来备份的 */
async function checkOwner({ dir, owner }: BackupPlace): Promise<void> {
  listBackups(dir);
  const path = join(dir, 'owner');
  if (!existsSync(path)) await writeFile(path, owner, { mode: 0o600 });
  else if (readFileSync(path, 'utf8') !== owner) throw new UserError('这个备份位置正由另一套环境使用，没有备份。请在服务器上运行 mech-design backup-dir <目录> 换一个；确认另一套已经停用的，不写目录就接着用这里');
}
export const claimPlace = ({ dir, owner }: Pick<BackupPlace, 'dir' | 'owner'>): Promise<void> => writeFile(join(dir, 'owner'), owner, { mode: 0o600 });

async function copyAll({ db, root, place }: Place, alive: () => void, waitMs: number): Promise<string> {
  const { dir } = place;
  // 上次没有做完的
  for (const n of await readdir(dir)) if (n.endsWith('.part')) await rm(join(dir, n), { recursive: true, force: true });
  const name = nameOf(new Date());
  const part = join(dir, `${name}.part`);
  await mkdir(part, { mode: 0o700 });
  await needSpace(dir, await databaseSize(db));
  const files: BackupFile[] = [];
  const add = async (base: string, prefix: string, wanted: (path: string) => boolean = () => true) => {
    for (const file of listFiles(base)) {
      const path = `${prefix}/${file}`;
      if (wanted(path)) files.push(await store(dir, join(base, file), path));
    }
  };
  // 升级以前用新版程序备份时，记录还在文件里，须与数据库是同一时刻的，占着抓取锁一起取
  const taken = await untilFree(waitMs, () => holdLock(db, 'fetch', async (held) => {
    const migrations = await appliedMigrations(db);
    const database = await dump(place.databaseUrl, join(part, DUMP));
    await add(root, 'library', (p) => !RAW.test(p));
    held();
    return { migrations, database };
  }));
  // 原件只增不改，放开锁以后再取，数据库里登记过的都已经在了
  for (const file of listFiles(root)) {
    const path = `library/${file}`;
    if (!RAW.test(path)) continue;
    try {
      files.push(await store(dir, join(root, file), path));
    } catch (e) {
      // 上传没有成功而删掉的
      if (code(e) !== 'ENOENT' || existsSync(join(root, file))) throw e;
    }
  }
  if (place.certs) await add(place.certs, 'certs');
  const settings = Object.entries(place.settings).map(([k, v]) => `${k}='${v}'\n`).join('');
  await writeFile(join(part, 'settings.env'), settings, { mode: 0o600 });
  const manifest: Manifest = { format: 1, version: place.version, ...taken, files };
  await writeFile(join(part, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
  for (const f of ['settings.env', 'manifest.json']) await sync(join(part, f));
  alive();
  await checkOwner(place);
  await rename(part, join(dir, name));
  return name;
}

async function untilFree<T>(waitMs: number, run: () => Promise<T>): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof BusyError) || Date.now() >= until) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const dateOf = (name: string) => new Date(+name.slice(0, 4), +name.slice(4, 6) - 1, +name.slice(6, 8), +name.slice(9, 11), +name.slice(11, 13), +name.slice(13, 15));

/** 删掉超过保留天数的备份，再删没有哪次备份用到的文件。最近一次始终保留；有清单读不出来时，共用的文件一个也不删 */
async function prune(dir: string, keepDays: number): Promise<void> {
  const oldest = Date.now() - keepDays * 86_400_000;
  for (const n of listBackups(dir).slice(0, -1)) if (dateOf(n).getTime() < oldest) await rm(join(dir, n), { recursive: true, force: true });
  const used = new Set<string>();
  for (const n of listBackups(dir)) {
    try {
      for (const f of readManifest(dir, n).files) used.add(f.sha256);
    } catch (e) {
      throw new UserError(`${(e as Error).message}，没有清理旧备份用过的文件。这次备份已经不能用，请删除备份位置里的 ${n} 目录`);
    }
  }
  const pool = join(dir, 'files');
  if (!existsSync(pool)) return;
  for (const sub of await readdir(pool)) for (const file of await readdir(join(pool, sub))) if (!used.has(file)) await rm(join(pool, sub, file), { force: true });
}

/** 最近一个凌晨 2 点以后还没有备份过，就备份一次；停机期间错过的，恢复后补上。备份过的只清理旧的，清理不了时抛错 */
export async function backupIfDue({ now = new Date(), ...options }: Place & { now?: Date }): Promise<string | null> {
  const { db, place } = options;
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < HOUR ? 1 : 0), HOUR);
  const last = listBackups(place.dir).at(-1);
  if (!last || dateOf(last) < due) return takeBackup(options);
  await holdLock(db, 'backup', async () => {
    await checkOwner(place);
    await prune(place.dir, place.keepDays);
  }).catch((e: unknown) => { throw explain(e); });
  return null;
}

/** 备份和数据在同一块硬盘时抛错，列入待办 */
export function checkBackupDisk(root: string, { dir }: BackupPlace): void {
  listBackups(dir);
  if (statSync(root).dev === statSync(dir).dev) {
    throw new UserError('备份和数据在同一块硬盘，硬盘坏了会一起丢。请在服务器上运行 mech-design backup-dir <目录>，换到另一块硬盘或网络存储');
  }
}
