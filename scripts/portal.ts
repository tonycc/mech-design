// 一条命令在本机打开门户：备好数据库、导入 records/、构建页面、启动服务
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp, connect, migrateAll, schema } from '@mech-design/server';
import { checkLibrary, importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { sql } from 'drizzle-orm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENV = join(ROOT, 'deploy/.env');
const DEMO_LIBRARY = join(ROOT, 'tests/fixtures/library');
const demo = process.argv.includes('--demo');
const unknown = process.argv.slice(2).filter((a) => a !== '--demo');
if (unknown.length) throw new Error(`不认识的参数 ${unknown.join(' ')}。用法：pnpm portal [--demo]`);
const port = Number(process.env.PORT ?? 4317);

/** 没有指定数据库时，用 deploy/compose.yaml 在本机启动一个，密码随机生成，只存在 deploy/.env */
function localDatabase(): string {
  if (!existsSync(ENV)) {
    const password = randomBytes(18).toString('hex');
    const dbPort = process.env.DB_PORT ?? '55417';
    writeFileSync(ENV, `DB_PASSWORD=${password}\nDB_PORT=${dbPort}\nDATABASE_URL=postgres://postgres:${password}@127.0.0.1:${dbPort}/mech_design\n`, { mode: 0o600 });
  }
  process.loadEnvFile(ENV);
  const { DB_PASSWORD, DB_PORT = '55417', DATABASE_URL = DB_PASSWORD && `postgres://postgres:${encodeURIComponent(DB_PASSWORD)}@127.0.0.1:${DB_PORT}/mech_design` } = process.env;
  if (!DATABASE_URL) throw new Error('deploy/.env 里没有 DB_PASSWORD，请补上后重试');
  console.log('正在启动数据库…');
  try {
    execFileSync('docker', ['compose', '-f', join(ROOT, 'deploy/compose.yaml'), '--env-file', ENV, 'up', '-d', '--wait'], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    const { code, stderr } = e as { code?: string; stderr?: Buffer };
    throw new Error(code === 'ENOENT' ? '没有找到 docker，请先安装并启动 Docker Desktop，或自行设置 DATABASE_URL' : `数据库没有启动成功，请确认 Docker 已打开：\n${stderr}`);
  }
  return DATABASE_URL;
}

/** 演示用的库另建，不影响正式内容 */
async function demoDatabase(url: string): Promise<string> {
  const target = new URL(url);
  target.pathname = '/mech_design_demo';
  const { db, close } = connect(url);
  try {
    const { rowCount } = await db.execute(sql`select 1 from pg_database where datname = 'mech_design_demo'`);
    if (!rowCount) await db.execute(sql`create database mech_design_demo`);
  } finally {
    await close();
  }
  return target.href;
}

/** 导入是整体替换，所以把仓库里的品类和虚构品类放到一起，一次导入 */
function readRecords() {
  if (!demo) return readLibrary(ROOT);
  const merged = mkdtempSync(join(tmpdir(), 'mech-portal-'));
  try {
    for (const from of [ROOT, DEMO_LIBRARY]) {
      for (const dir of ['common', 'domains']) if (existsSync(join(from, dir))) cpSync(join(from, dir), join(merged, dir), { recursive: true });
    }
    return readLibrary(merged);
  } finally {
    rmSync(merged, { recursive: true, force: true });
  }
}

const base = process.env.DATABASE_URL ?? localDatabase();
const { db, close } = connect(demo ? await demoDatabase(base) : base);
await migrateAll(db);

const library = readRecords();
const errors = checkLibrary(library).filter((i) => i.level === 'error');
if (errors.length) {
  console.error(`有 ${errors.length} 处不合格，没有导入：`);
  for (const e of errors) console.error(`  ${e.where}  ${e.message}`);
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.domainVocabularies);
  if (!row?.n) {
    await close();
    process.exit(1);
  }
  console.error('门户继续显示上次导入的内容。');
} else {
  const { written } = await importLibrary(db, library);
  console.log(`已导入：专利 ${written.patents} 件、设计知识与结构 ${written.knowledge} 条`);
}

console.log('正在构建页面…');
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
execFileSync(pnpm, ['--silent', '--filter', '@mech-design/web', 'build', '--logLevel', 'warn'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });

const app = buildApp({ db, webRoot: join(ROOT, 'packages/web/dist') });
try {
  // 还没有登录，只允许本机访问
  await app.listen({ host: '127.0.0.1', port });
} catch (e) {
  await close();
  if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
  console.error(`端口 ${port} 已被占用。门户可能已经在运行；要换端口，用 PORT=4318 pnpm portal`);
  process.exit(1);
}
console.log(`\n门户已启动：http://localhost:${port}\n按 Ctrl+C 停止`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(close).then(() => process.exit(0)));
}
