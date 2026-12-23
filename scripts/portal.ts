// 一条命令在本机打开门户：备好数据库、导入 records/、构建页面、启动服务
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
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

function docker(args: string[]): string {
  try {
    return execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  } catch (e) {
    const { code, stderr } = e as { code?: string; stderr?: string };
    throw new Error(code === 'ENOENT' ? '没有找到 docker，请先安装并启动 Docker Desktop，或自行设置 DATABASE_URL' : `数据库没有启动成功，请确认 Docker 已打开：\n${stderr}`);
  }
}

/** 没有指定数据库时，用 deploy/compose.yaml 在本机启动一个，密码随机生成，只存在 deploy/.env */
function localDatabase(): string {
  if (!existsSync(ENV)) {
    const volume = `${process.env.COMPOSE_PROJECT_NAME ?? 'mech-design'}_db`;
    if (docker(['volume', 'ls', '-q', '--filter', `name=^${volume}$`])) {
      throw new Error(`本机已有以前建的数据库（数据卷 ${volume}），但找不到存有它密码的 deploy/.env。请把原来的 deploy/.env 放回来；确定不要旧内容时，先运行 DB_PASSWORD=x docker compose -f deploy/compose.yaml down -v 删除它，再重试`);
    }
    const password = randomBytes(18).toString('hex');
    const dbPort = process.env.DB_PORT ?? '55417';
    writeFileSync(ENV, `DB_PASSWORD=${password}\nDB_PORT=${dbPort}\nDATABASE_URL=postgres://postgres:${password}@127.0.0.1:${dbPort}/mech_design\n`, { mode: 0o600 });
  }
  const chosen = process.env.DB_PORT;
  const kept = parseEnv(readFileSync(ENV, 'utf8')).DB_PORT ?? '55417';
  if (chosen && chosen !== kept) {
    // 换了端口就记下来，pnpm records:import 等命令也要连到新端口
    const lines = readFileSync(ENV, 'utf8').split('\n').filter((l) => !/^\s*DB_PORT\s*=/.test(l));
    writeFileSync(ENV, [`DB_PORT=${chosen}`, ...lines.map((l) => (/^\s*DATABASE_URL\s*=/.test(l) ? l.replace(`127.0.0.1:${kept}/`, `127.0.0.1:${chosen}/`) : l))].join('\n'));
  }
  process.loadEnvFile(ENV);
  const { DB_PASSWORD, DB_PORT = '55417', DATABASE_URL = DB_PASSWORD && `postgres://postgres:${encodeURIComponent(DB_PASSWORD)}@127.0.0.1:${DB_PORT}/mech_design` } = process.env;
  if (!DATABASE_URL) throw new Error('deploy/.env 里没有 DB_PASSWORD，请补上后重试');
  if (new URL(DATABASE_URL).port !== DB_PORT) throw new Error(`deploy/.env 里 DATABASE_URL 的端口与 DB_PORT（${DB_PORT}）不一致，请改成相同的`);
  console.log('正在启动数据库…');
  docker(['compose', '-f', join(ROOT, 'deploy/compose.yaml'), '--env-file', ENV, 'up', '-d', '--wait']);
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
  const kept = await db.select({ name: schema.domainVocabularies.name }).from(schema.domainVocabularies);
  // 旧版本导入的内容没有中文名，新版页面打不开
  if (!kept.length || kept.some((v) => !v.name)) {
    console.error(kept.length ? '库里是旧版本导入的内容，新版门户打不开。请改好以上记录再启动。' : '库里还没有内容，请改好以上记录再启动。');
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
