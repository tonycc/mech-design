import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { collectionSchema as c, connect, type Db, enqueueJobs, hasPgroonga, migrateAll } from '@mech-design/server';
import { DEMO, REPO } from '../library.ts';

const admin = connect();
// 门户离不开 PGroonga，本地普通 PostgreSQL 上跳过
const search = await hasPgroonga(admin.db);
const skipped = !search && !process.env.REQUIRE_PGROONGA;
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let root: string;
let portal: ChildProcess | undefined;
let output = '';

/** 门户按脚本所在位置找代码和记录，所以把代码和虚构知识库复制到一起，不改动本仓库 */
function copyRepo(): string {
  const copy = realpathSync(mkdtempSync(join(tmpdir(), 'mech-dev-')));
  const link = { recursive: true, verbatimSymlinks: true };
  for (const dir of ['packages', 'scripts', 'package.json']) cpSync(join(REPO, dir), join(copy, dir), link);
  cpSync(DEMO, copy, { recursive: true });
  const modules = join(copy, 'node_modules');
  mkdirSync(modules);
  for (const entry of readdirSync(join(REPO, 'node_modules'))) if (!entry.startsWith('.vi') && entry !== '@mech-design') symlinkSync(join(REPO, 'node_modules', entry), join(modules, entry));
  // 本项目的包要指向副本，否则改了副本也不起作用
  cpSync(join(REPO, 'node_modules/@mech-design'), join(modules, '@mech-design'), link);
  return copy;
}
const freePort = () => new Promise<number>((resolve) => {
  const socket = createServer().listen(0, '127.0.0.1', () => {
    const { port } = socket.address() as { port: number };
    socket.close(() => resolve(port));
  });
});
const says = (text: string) => vi.waitFor(() => expect(output).toContain(text), { timeout: 25_000, interval: 50 });
const edit = (change: (code: string) => string) => {
  const file = join(root, 'packages/wiki-compiler/src/jobs.ts');
  const code = readFileSync(file, 'utf8');
  writeFileSync(file, change(code));
  return () => writeFileSync(file, code);
};
const children = () => execFileSync('pgrep', ['-P', String(portal!.pid)], { encoding: 'utf8' }).trim().split('\n').map(Number);
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

beforeAll(async () => {
  if (skipped) return;
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { collection: true });
  // 不访问真实网站
  await db.update(c.dataSources).set({ state: 'disabled' });
  root = copyRepo();
  portal = spawn(process.execPath, [join(root, 'scripts/portal.ts')], { cwd: root, env: { ...process.env, DATABASE_URL: url.href, PORT: String(await freePort()) }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [portal.stdout!, portal.stderr!]) stream.on('data', (chunk) => { output += chunk; });
  await says('门户已启动');
});
afterAll(async () => {
  portal?.kill('SIGKILL');
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)} with (force)`);
  await admin.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

it.skipIf(skipped)('改代码后不重启门户：正在运行的任务做完，排队的用新代码；代码写错时说明，改好后恢复；门户被强行结束时一并退出', async () => {
  // 没有原件的上传任务马上失败，不用联网；锁住任务记录，让第一个停在运行中
  let release!: () => void;
  const locked = db.transaction(async (tx) => {
    await tx.execute(sql`lock table job_logs in exclusive mode`);
    await new Promise<void>((resolve) => { release = resolve; });
  });
  await vi.waitFor(() => expect(release).toBeTypeOf('function'), { timeout: 10_000 });
  try {
    await enqueueJobs(db, 'upload', ['DEMO-1', 'DEMO-2']);
    await says('任务 DEMO-1  上传任务缺少原件记录');
    edit((code) => code.replace('上传任务缺少原件记录', '新代码：缺少原件'));
    await says('正在运行的任务做完后，换用新代码');
    expect(output).not.toContain('DEMO-2');
  } finally {
    release();
    await locked;
  }
  await says('任务 DEMO-2  新代码：缺少原件');
  await vi.waitFor(async () => expect(await db.select({ state: c.ingestJobs.state, problem: c.ingestJobs.problem, runs: c.ingestJobs.runs, interruptions: c.ingestJobs.interruptions }).from(c.ingestJobs).orderBy(asc(c.ingestJobs.id))).toEqual([
    { state: 'failed', problem: '上传任务缺少原件记录', runs: 1, interruptions: 0 },
    { state: 'failed', problem: '新代码：缺少原件', runs: 1, interruptions: 0 },
  ]), { timeout: 10_000 });

  // 故意写错
  const undo = edit((code) => `${code}\nconst = ;`);
  await says('后台任务已停止。改好代码并保存后会自动重启');
  await enqueueJobs(db, 'upload', ['DEMO-3']);
  undo();
  await says('任务 DEMO-3  新代码：缺少原件');

  expect(portal!.exitCode).toBeNull();
  const pids = children();
  expect(pids.length).toBeGreaterThanOrEqual(2);
  portal!.kill('SIGKILL');
  await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 10_000 });
}, 60_000);
