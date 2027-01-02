import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BusyError, collectionSchema as c, connect, type Db, getTodo, hasPgroonga, holdLock, isNewer, isTooOld, migrateAll, schema } from '@mech-design/server';
import { auditTables, type BackupPlace, backupIfDue, checkBackup, hashFile, listBackups, listFiles, openLibrary, poolPath, readManifest, restoreBackup, runBackground, takeBackup } from '@mech-design/wiki-compiler';
import { Copy, REPO } from '../library.ts';

// 本机没有装 pg_dump 时跳过；CI 里必须有
const tools = spawnSync('pg_dump', ['--version']).status === 0 || Boolean(process.env.REQUIRE_PGROONGA);
const admin = connect();
const search = await hasPgroonga(admin.db);
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${name}` }).href;
const PAGE = `originals/patents/US9000001B2.txt`;
const RAW = `originals/uploads/paper.txt`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let home: string;
let place: BackupPlace;
const reopen = () => { ({ db, close } = connect(url)); };
const text = (file: string) => readFileSync(copy.path(file), 'utf8');
/** 数据库里的全部记录和修改历史 */
const stored = async () => ({ records: await db.select().from(schema.libraryRecords).orderBy(schema.libraryRecords.kind, schema.libraryRecords.id), history: await db.select().from(schema.libraryHistory).orderBy(schema.libraryHistory.id) });
const files = () => listFiles(copy.root).filter((f) => !f.startsWith('private/')).map((f) => `${f} ${text(f)}`);
const take = (more: Partial<BackupPlace> = {}) => takeBackup({ db, root: copy.root, place: { ...place, ...more } });
const restore = async (at: string) => {
  await close();
  try {
    return await restoreBackup({ dir: place.dir, name: at, root: copy.root, certs: place.certs, databaseUrl: url, owner: place.owner });
  } finally {
    reopen();
  }
};
/** 当作几天以前的 */
const age = (at: string, to: string) => { renameSync(join(place.dir, at), join(place.dir, to)); return to; };
const problems = async () => Object.fromEntries((await getTodo(db)).background.map((b) => [b.kind, b.message]));

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  reopen();
  await migrateAll(db, { withoutSearch: !search, collection: true });
});
beforeEach(async () => {
  copy = new Copy(db);
  home = mkdtempSync(join(tmpdir(), 'mech-backup-'));
  for (const d of ['store', 'certs']) mkdirSync(join(home, d));
  writeFileSync(join(home, 'certs/privkey.pem'), 'key');
  place = { dir: join(home, 'store'), certs: join(home, 'certs'), databaseUrl: url, keepDays: 30, owner: 'this', settings: { MODEL_KEY_SECRET: 'secret' }, version: 'v9.9.9' };
  mkdirSync(copy.path(`originals/uploads`), { recursive: true });
  writeFileSync(copy.path(RAW), '原件');
  await db.delete(c.uploadedFiles);
  await db.insert(c.uploadedFiles).values({ refId: 'REF-900', kind: 'paper', path: RAW, sha256: (await hashFile(copy.path(RAW))).sha256, title: '示例' });
  await db.delete(schema.errorReports);
  await db.insert(schema.errorReports).values({ targetType: 'knowledge', targetId: 'DK-DEMO-001', description: '数值不对', reportedBy: '甲', reportedOn: '2026-12-27', status: 'open' });
  await copy.save();
});
afterEach(() => {
  copy.dispose();
  rmSync(home, { recursive: true, force: true });
});
afterAll(async () => {
  await close();
  for (const n of [name, `${name}_restoring`]) await admin.db.execute(sql`drop database if exists ${sql.identifier(n)}`);
  await admin.close();
});

describe.skipIf(!tools)('备份与恢复', () => {
  it('另存的专利 PDF 随备份恢复；备份时就缺少或变了的列出来', async () => {
    const names = ['kept', 'lost', 'changed'].map((n) => `originals/patents/${n}.pdf`);
    mkdirSync(copy.path(`originals/patents`), { recursive: true });
    for (const path of names) {
      writeFileSync(copy.path(path), `%PDF- ${path}`);
      await db.insert(c.patentPdfs).values({ publication: path, path, sha256: (await hashFile(copy.path(path))).sha256 });
    }
    rmSync(copy.path(names[1]!));
    writeFileSync(copy.path(names[2]!), '变了');
    const at = await take();
    rmSync(copy.path(names[0]!));
    const result = await restore(at);
    expect(text(names[0]!)).toBe(`%PDF- ${names[0]}`);
    expect(result.originals).toBe(2);
    expect(result.notes.join()).toMatch(/缺少或变了：.*lost\.pdf.*changed\.pdf/);
    expect(result.notes.join()).not.toContain('kept');
    await db.delete(c.patentPdfs);
  });

  it('升级前的备份里没有登记 PDF 的表，也能恢复', async () => {
    await db.execute(sql`alter table patent_pdfs rename to patent_pdfs_kept`);
    const at = await take();
    expect(await restore(at)).toMatchObject({ originals: 1, notes: [] });
    await db.execute(sql`alter table patent_pdfs_kept rename to patent_pdfs`);
  });

  it('恢复后知识、修改历史、其他数据、原件和证书都和备份时相同', async () => {
    const before = [files(), await stored()];
    const at = await take();
    expect(readManifest(place.dir, at).version).toBe('v9.9.9');
    expect(readFileSync(join(place.dir, at, 'settings.env'), 'utf8')).toBe("MODEL_KEY_SECRET='secret'\n");
    expect(statSync(join(place.dir, at)).mode & 0o777).toBe(0o700);

    appendFileSync(copy.path(PAGE), '\n改过');
    await db.delete(schema.libraryRecords).where(eq(schema.libraryRecords.id, 'DK-DEMO-001'));
    await db.delete(schema.libraryHistory);
    writeFileSync(copy.path(`originals/uploads/later.txt`), '后来的原件');
    rmSync(copy.path(RAW));
    writeFileSync(join(home, 'certs/privkey.pem'), 'other');
    await db.delete(schema.errorReports);
    await db.delete(schema.wikiPages);
    await db.execute(sql`create table added_later (id int)`);

    const result = await restore(at);
    expect(result.notes).toEqual([]);
    expect(result).toMatchObject({ originals: 1 });
    expect(result.patents).toBeGreaterThan(0);
    expect([files(), await stored()]).toEqual(before);
    await auditTables({ db, root: copy.root });
    expect(text(`private/before-restore/originals/uploads/later.txt`)).toBe('后来的原件');
    expect(readFileSync(join(home, 'certs/privkey.pem'), 'utf8')).toBe('key');
    expect(await db.$count(schema.errorReports)).toBe(1);
    expect(await db.$count(schema.wikiPages)).toBeGreaterThan(0);
    expect((await db.execute(sql`select to_regclass('added_later') as t`)).rows[0]).toEqual({ t: null });
    // 恢复的库照常能用
    await migrateAll(db, { withoutSearch: !search, collection: true });
    if (search) expect((await db.execute(sql`select 1 from pg_indexes where indexdef like '%pgroonga%'`)).rowCount).toBeGreaterThan(0);
  });

  it('备份时就缺的原件、与记录不一致的查询内容要写明，启动后恢复一致', async () => {
    rmSync(copy.path(RAW));
    await db.delete(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-001'));
    const { notes } = await restore(await take());
    expect(notes.join()).toContain(`备份时就已经缺少或变了：${RAW}`);
    expect(notes.join()).toContain('查询用的内容与记录不一致，启动时会重新整理：DK-DEMO-001');
    expect(await openLibrary({ db, root: copy.root })).toBeNull();
    await auditTables({ db, root: copy.root });
  });

  it('备份缺少或损坏时不恢复，原来的内容不变；下次备份会补好', async () => {
    const at = await take();
    const { sha256 } = readManifest(place.dir, at).files.find((f) => f.path.endsWith(RAW))!;
    writeFileSync(poolPath(place.dir, sha256), '坏了');
    appendFileSync(copy.path(PAGE), '\n改过');
    await expect(restore(at)).rejects.toThrow(`不完整，缺少或损坏：library/${RAW}`);
    expect(text(PAGE)).toContain('改过');
    renameSync(join(place.dir, at), join(place.dir, '20200101-020000'));
    await take({ keepDays: 100_000 });
    await expect(checkBackup(place.dir, '20200101-020000')).resolves.toBeTruthy();
    writeFileSync(join(place.dir, '20200101-020000/database.dump'), '');
    await expect(checkBackup(place.dir, '20200101-020000')).rejects.toThrow('database.dump');
    await expect(checkBackup(place.dir, '20200102-020000')).rejects.toThrow('没有备份 20200102-020000');
  });

  it('来自更新版本的备份不恢复', async () => {
    const at = await take();
    const path = join(place.dir, at, 'manifest.json');
    const manifest = readManifest(place.dir, at);
    expect(isNewer(manifest.migrations)).toBe(false);
    writeFileSync(path, JSON.stringify({ ...manifest, migrations: { ...manifest.migrations, tables: Date.now() * 2 } }));
    await expect(checkBackup(place.dir, at)).rejects.toThrow('来自更新的版本 v9.9.9');
  });

  it('来自 v0.2.0 或更早版本的备份不恢复，写明原因，原来的内容不变', async () => {
    const before = await stored();
    const at = await take();
    const manifest = readManifest(place.dir, at);
    expect(isTooOld(manifest.migrations)).toBe(false);
    writeFileSync(join(place.dir, at, 'manifest.json'), JSON.stringify({ ...manifest, version: 'v0.2.0', migrations: { ...manifest.migrations, tables: 1 } }));
    await expect(restore(at)).rejects.toThrow('来自 v0.2.0，知识的格式已不支持');
    expect(await stored()).toEqual(before);
  });

  it('现有数据来自旧版本：升级前的检查和门户启动都不通过，提示重新安装，什么也没有改', async () => {
    const before = await stored();
    const { rows } = await db.execute<{ id: number; created_at: string }>(sql`select id, created_at from drizzle.migrations_tables`);
    await db.execute(sql`update drizzle.migrations_tables set created_at = 1`);
    try {
      for (const args of [['scripts/backup.ts', '--check'], ['scripts/serve.ts']]) {
        const r = spawnSync(process.execPath, args, { cwd: REPO, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url, LIBRARY_ROOT: copy.root, BACKUP_STORE: place.dir, PORT: '0' } });
        expect([args[0], r.status]).toEqual([args[0], 1]);
        // 没有构建过页面的机器上，门户在这以前就退出了
        if (!r.stderr.includes('没有页面文件')) expect(r.stderr).toMatch(/v0\.2\.0 或更早的版本[^]*请重新安装/);
      }
    } finally {
      for (const r of rows) await db.execute(sql`update drizzle.migrations_tables set created_at = ${r.created_at} where id = ${r.id}`);
    }
    expect(await stored()).toEqual(before);
  });

  it('只删超过保留天数的，别的备份还要用的文件留着', async () => {
    writeFileSync(copy.path(`originals/uploads/old.txt`), '只在旧备份里');
    const old = age(await take(), '20200101-020000');
    const only = readManifest(place.dir, old).files.find((f) => f.path.endsWith('old.txt'))!.sha256;
    rmSync(copy.path(`originals/uploads/old.txt`));
    const at = await take();
    expect(listBackups(place.dir)).toEqual([at]);
    expect(existsSync(poolPath(place.dir, only))).toBe(false);
    await expect(checkBackup(place.dir, at)).resolves.toBeTruthy();
    expect(readdirSync(place.dir).filter((n) => n.endsWith('.part'))).toEqual([]);
  });

  it('旧备份的清单坏了时照样备份，清理不了的列入待办；没有备份用到的文件清理掉', async () => {
    const old = age(await take(), `${new Date().getFullYear()}0101-020000`);
    writeFileSync(join(place.dir, old, 'manifest.json'), '{');
    const at = await take({ keepDays: 9999 });
    expect(listBackups(place.dir)).toContain(at);
    const orphan = poolPath(place.dir, 'ab'.repeat(32));
    mkdirSync(join(orphan, '..'), { recursive: true });
    writeFileSync(orphan, '');
    const options = { db, root: copy.root, split: { secret: undefined }, backup: { ...place, keepDays: 9999 } };
    expect(await runBackground(options, 'backup')).toBe(false);
    expect((await problems()).backup).toContain(`请删除备份位置里的 ${old} 目录`);
    expect(existsSync(orphan)).toBe(true);
    rmSync(join(place.dir, old), { recursive: true });
    expect(await runBackground(options, 'backup')).toBe(true);
    expect(existsSync(orphan)).toBe(false);
    await expect(checkBackup(place.dir, at)).resolves.toBeTruthy();
  });

  it('只读的原件也能备份', async () => {
    chmodSync(copy.path(RAW), 0o444);
    await expect(checkBackup(place.dir, await take())).resolves.toBeTruthy();
  });

  it('同一个备份位置只归一套环境：恢复出另一套后，原来的不再写入', async () => {
    const at = await take();
    await restoreBackup({ dir: place.dir, name: at, root: copy.root, databaseUrl: url, owner: 'other' });
    await close();
    reopen();
    await expect(take()).rejects.toThrow('正由另一套环境使用');
    expect(listBackups(place.dir)).toEqual([at]);
    age(at, '20200101-020000');
    await expect(take({ owner: 'other' })).resolves.toBeTruthy();
  });

  it('每天凌晨 2 点以后备份一次，错过的补上', async () => {
    const due = (now: Date) => backupIfDue({ db, root: copy.root, place, now });
    const first = await due(new Date(2026, 11, 28, 1));
    expect(first).not.toBeNull();
    age(first!, '20261227-020003');
    expect(await due(new Date(2026, 11, 28, 1, 59))).toBeNull();
    expect(await due(new Date(2026, 11, 28, 2, 1))).not.toBeNull();
  });

  it('正在改动记录时先不备份；没有备份成功或和数据同一块硬盘时列入待办，好了以后去掉', async () => {
    await holdLock(db, 'fetch', async () => { await expect(take()).rejects.toThrow(BusyError); });
    const options = { db, root: copy.root, split: { secret: undefined } };
    const lost = { ...options, backup: { ...place, dir: join(home, 'none') } };
    expect(await runBackground(lost, 'backup')).toBe(false);
    expect((await problems()).backup).toContain('备份位置读不到');
    expect(await runBackground({ ...options, backup: place }, 'backup')).toBe(true);
    expect(await runBackground({ ...options, backup: place }, 'backup_disk')).toBe(false);
    const left = await problems();
    expect(left.backup).toBeUndefined();
    expect(left.backup_disk).toContain('同一块硬盘');
    // 开发环境没有备份位置
    expect(await runBackground(options, 'backup_disk')).toBe(true);
    expect(await problems()).toEqual({});
  });
});
