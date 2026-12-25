// 一条命令在本机打开门户：备好数据库、导入 records/、启动接口和页面，改代码后自动刷新
import { type ChildProcess, execFileSync, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { type IncomingMessage, request, type ServerResponse } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { BusyError, collectionSchema, connect, describeError, ensureFirstAccount, migrateAll, type NewAccount, resetDemoAccounts, schema, SECRET_VARIABLE, UserError } from '@mech-design/server';
import { addTerms, importRecords, type JobOptions, runBackground, runNext } from '@mech-design/wiki-compiler';
import { BACKGROUND_KINDS, type BackgroundKind, ROLE_NAME } from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import { createServer } from 'vite';
import { ensureModelSecret } from './model-secret.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'packages/web');
const ENV = join(ROOT, 'deploy/.env');
const DEMO_LIBRARY = join(ROOT, 'tests/fixtures/library');
const demo = process.argv.includes('--demo');
const unknown = process.argv.slice(2).filter((a) => a !== '--demo');
if (unknown.length) throw new Error(`不认识的参数 ${unknown.join(' ')}。用法：pnpm dev [--demo]`);
const port = Number(process.env.PORT ?? 4317);

/** 端口被占用时抛错 */
function checkPort(wanted: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createSocket().once('error', reject);
    socket.listen(wanted, '127.0.0.1', () => socket.close(() => resolve()));
  });
}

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
  if (ensureModelSecret(ENV)) console.log('已在 deploy/.env 新建加密大模型密钥用的 MODEL_KEY_SECRET，请与数据库一起保管。以前保存过的大模型密钥须重新填写');
  process.loadEnvFile(ENV);
  const { DB_PASSWORD, DB_PORT = '55417', DATABASE_URL = DB_PASSWORD && `postgres://postgres:${encodeURIComponent(DB_PASSWORD)}@127.0.0.1:${DB_PORT}/mech_design` } = process.env;
  if (!DATABASE_URL) throw new Error('deploy/.env 里没有 DB_PASSWORD，请补上后重试');
  if (new URL(DATABASE_URL).port !== DB_PORT) throw new Error(`deploy/.env 里 DATABASE_URL 的端口与 DB_PORT（${DB_PORT}）不一致，请改成相同的`);
  console.log('正在启动数据库…');
  // 需要的变量已读入环境。不让它读 deploy/.env：格式不对时，它的报错会带出里面的密钥
  docker(['compose', '-f', join(ROOT, 'deploy/compose.yaml'), '--env-file', devNull, 'up', '-d', '--wait']);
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

/** 虚构品类另加一条候选用语，用来演示处理和发布 */
function addDemoTerm(root: string) {
  const file = 'domains/demo-hinge/records/patents/FAM-DEMO/US90000001.yaml';
  const changes = new Map<string, string | null>([[file, readFileSync(join(root, file), 'utf8').replace('[pin_joins_leaves, tapered_pin_end]', '[pin_joins_leaves, conical_pin_tip]')]]);
  addTerms(root, changes, 'demo-hinge', [{ id: 'conical_pin_tip', kind: '零件', name: '圆锥销尖', synonyms: [], includes: [], key: true }]);
  for (const [path, content] of changes) writeFileSync(join(root, path), content!);
}

/** 导入是整体替换，所以把仓库里的品类和虚构品类放到一起，一次导入。页面上的改动也只写进这份副本，退出时删除 */
function demoLibrary(): string {
  const merged = mkdtempSync(join(tmpdir(), 'mech-portal-'));
  process.once('exit', () => rmSync(merged, { recursive: true, force: true }));
  for (const from of [ROOT, DEMO_LIBRARY]) {
    for (const dir of ['common', 'domains']) if (existsSync(join(from, dir))) cpSync(join(from, dir), join(merged, dir), { recursive: true });
  }
  addDemoTerm(merged);
  return merged;
}

try {
  await checkPort(port);
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
  console.error(`端口 ${port} 已被占用。门户可能已经在运行；要换端口，用 PORT=4318 pnpm dev`);
  process.exit(1);
}

const base = process.env.DATABASE_URL ?? localDatabase();
const url = demo ? await demoDatabase(base) : base;
const { db, close } = connect(url);
await migrateAll(db, { collection: true });

const libraryRoot = demo ? demoLibrary() : ROOT;
// 演示的副本每次重新生成，上次没有写完的不用还原
if (demo) await db.delete(collectionSchema.recordsCommits);
/** 没有导入的原因 */
let problems: string[] = [];
try {
  const { issues, result } = await importRecords({ db, root: libraryRoot });
  problems = issues.filter((i) => i.level === 'error').map((e) => `${e.where}  ${e.message}`);
  if (result) console.log(`已导入：专利 ${result.written.patents} 件、设计知识与结构 ${result.written.knowledge} 条`);
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  problems = [e.message];
}
if (problems.length) {
  console.error('没有导入：');
  for (const p of problems) console.error(`  ${p}`);
  const kept = await db.select({ name: schema.domainVocabularies.name }).from(schema.domainVocabularies);
  // 旧版本导入的内容没有中文名，新版页面打不开
  if (!kept.length || kept.some((v) => !v.name)) {
    console.error(kept.length ? '库里是旧版本导入的内容，新版门户打不开。请先处理以上问题再启动。' : '库里还没有内容，请先处理以上问题再启动。');
    await close();
    process.exit(1);
  }
  console.error('门户继续显示上次导入的内容。');
}

await close();

let api: ChildProcess | undefined;
let apiPort: number | undefined;
let launched = false;
let started!: () => void;
const ready = new Promise<void>((resolve) => { started = resolve; });

const web = await createServer({
  root: WEB,
  logLevel: 'warn',
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    cors: false,
    // 默认整个仓库都能读到，包括 private/
    fs: { allow: [WEB, join(ROOT, 'packages/shared/src'), join(ROOT, 'node_modules')] },
  },
  plugins: [{ name: 'api', configureServer: ({ middlewares }) => void middlewares.use('/api', forward) }],
});

/** 把页面的请求转给接口。接口每次重启都换端口，所以不用固定地址的代理 */
function forward(req: IncomingMessage & { originalUrl?: string | undefined }, res: ServerResponse) {
  const fail = () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ message: '接口没有在运行，请查看启动门户的窗口' }));
  };
  if (!apiPort) return fail();
  const { method, headers, originalUrl: path } = req;
  req.pipe(request({ host: '127.0.0.1', port: apiPort, method, headers, path }, (reply) => {
    res.writeHead(reply.statusCode!, reply.headers);
    reply.on('error', fail).pipe(res);
  }).on('error', fail));
}

/** 结束旧的接口，包括还没启动完的，再启动新的 */
function startApi() {
  const restarted = launched;
  launched = true;
  stopApi();
  const child = (api = fork(join(ROOT, 'scripts/api.ts'), { env: { ...process.env, DATABASE_URL: url, LIBRARY_ROOT: libraryRoot, PORTAL_PORT: String(port), ...(demo ? {} : { RUNS_JOBS: '1' }) } }));
  const slow = setTimeout(() => console.error('接口 10 秒还没有启动好，请检查刚改的代码；保存后会重新启动'), 10_000);
  child.once('message', (actual) => {
    clearTimeout(slow);
    if (api !== child) return;
    apiPort = actual as number;
    started();
    if (restarted) console.log('接口已重启');
    web.ws.send({ type: 'full-reload' });
  });
  child.once('exit', () => {
    clearTimeout(slow);
    if (api !== child) return;
    api = apiPort = undefined;
    started();
    console.error('接口已停止。改好代码并保存后会自动重启');
  });
}
function stopApi() {
  const child = api;
  api = apiPort = undefined;
  child?.kill('SIGKILL');
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopApi();
    void web.close().finally(() => process.exit(0));
  });
}

// 不用 Vite 的监听：改了 vite.config.ts 后它会重建，原来登记的就失效了
let timer: NodeJS.Timeout | undefined;
for (const name of ['server', 'shared', 'wiki-compiler']) {
  watch(join(ROOT, 'packages', name, 'src'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(startApi, 200);
  });
}

startApi();
await ready;
await web.listen();

/** 运行排队的任务，并把到时间的自动重试和定期任务排上队。虚构品类不联网 */
async function runJobs() {
  let last = '';
  const nextAt: Record<BackgroundKind, number> = { retry: 0, schedule: 0, publish: 0, knowledge: 0 };
  for (;;) {
    let ran = false;
    const { db, close } = connect(url);
    try {
      const options: JobOptions = {
        db, root: ROOT, split: { secret: process.env[SECRET_VARIABLE] },
        onLog: (level, message, job) => (level === 'bad' ? console.error : console.log)(`任务 ${job.request}  ${message}`),
        onPublish: () => web.ws.send({ type: 'full-reload' }),
      };
      for (const kind of BACKGROUND_KINDS) {
        if (Date.now() < nextAt[kind]) continue;
        const ok = await runBackground(options, kind);
        // 自动重试和重新提炼要读全部记录，出错的也不会马上恢复，都不必太频繁
        if (!ok || kind === 'retry' || kind === 'knowledge') nextAt[kind] = Date.now() + 60_000;
      }
      const result = await runNext(options);
      ran = Boolean(result);
      last = '';
    } catch (e) {
      // 过几秒就会再试，同样的错误只说一次；锁被占用时等着就行
      const message = (e as Error).message;
      if (!(e instanceof BusyError) && message !== last) console.error(`任务没有运行：${message}`);
      last = message;
    } finally {
      await close();
    }
    if (!ran) await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
if (!demo) void runJobs();

/** 新建的账号；密码只在这里显示一次，所以等门户打开后再建 */
async function newAccounts(): Promise<NewAccount[]> {
  const { db, close } = connect(url);
  try {
    if (demo) return await resetDemoAccounts(db);
    const first = await ensureFirstAccount(db);
    return first ? [first] : [];
  } catch (e) {
    console.error('没有建好登录账号，请解决后重新启动：', describeError(e));
    return [];
  } finally {
    await close();
  }
}
const accounts = await newAccounts();

console.log(`\n门户已启动：http://localhost:${port}\n改代码后自动刷新；按 Ctrl+C 停止`);
if (accounts.length) {
  console.log(demo ? '\n演示账号，每次启动都换新密码：' : '\n已新建平台负责人账号，密码只显示这一次，请登录后修改：');
  for (const a of accounts) console.log(`  ${ROLE_NAME[a.role]}　账号 ${a.username}　密码 ${a.password}`);
}
