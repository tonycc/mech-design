import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const SCRIPT = join(import.meta.dirname, '../../deploy/install.sh');
const SERVER = join(import.meta.dirname, '../../deploy/server');
// 每条都要启动很多子进程，机器忙时很慢
vi.setConfig({ testTimeout: 30_000 });
let root: string;
let dir: string;
let taken: Server | undefined;

/** 假的 docker：只认安装脚本用到的命令 */
const docker = (version = '27.1.0') => {
  writeFileSync(join(root, 'bin/docker'), `#!/bin/sh
echo "$*" >>'${root}/calls'
echo "\${DB_PASSWORD-}\${DATA_DIR-}\${PROJECT-}\${COMPOSE_PROJECT_NAME-}" >>'${root}/leaked'
case "$*" in
  version*) echo '${version}' ;;
  *'cat '*'/compose.yaml') cat '${SERVER}/compose.yaml' ;;
  *'cat '*'/mech-design') cat '${SERVER}/mech-design' ;;
  *' up '*) [ ! -e '${root}/broken' ] ;;
  *setup-code.ts) echo ABCD-EFGH-JKMN-PQRS ;;
esac
`);
  chmodSync(join(root, 'bin/docker'), 0o755);
};
/** 假的 df，免得结果随本机的硬盘变化 */
const disk = (gb: string) => {
  writeFileSync(join(root, 'bin/df'), `#!/bin/sh\necho head\necho "disk 1 1 $((${gb} * 1048576)) 1% /"\n`);
  chmodSync(join(root, 'bin/df'), 0o755);
};
const run = (args: string[] = [], script = readFileSync(SCRIPT, 'utf8'), env: Record<string, string> = {}) => {
  const r = spawnSync('sh', ['-s', '--', '--yes', '--skip-net-check', '--image', 'example', '--dir', dir, '--port', '48123', ...args], { input: script, encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root, MECH_BIN_DIR: join(root, 'bin'), ...env } });
  return { status: r.status, text: r.stdout + r.stderr };
};
const settings = () => readFileSync(join(dir, '.env'), 'utf8');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mech-install-'));
  dir = join(root, 'srv/mech');
  mkdirSync(join(root, 'bin'));
  docker();
  disk('100');
});
afterEach(async () => {
  await new Promise((done) => (taken ? taken.close(done) : done(null)));
  taken = undefined;
  rmSync(root, { recursive: true, force: true });
});

it('按默认值装好，给出网址和初始化码；设置只有自己能读', () => {
  const { status, text } = run(['--host', 'mech.example.com']);
  expect(text).toContain('http://mech.example.com:48123');
  expect(text).toContain('初始化码 ABCD-EFGH-JKMN-PQRS');
  expect(status).toBe(0);
  expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
  expect(settings()).toMatch(/^DB_PASSWORD='[0-9a-f]{48}'$/m);
  expect(settings()).toMatch(/^MODEL_KEY_SECRET='[0-9a-f]{64}'$/m);
});

it('重复运行时设置、密码和主密钥都不变', () => {
  expect(run().status).toBe(0);
  const before = settings();
  const again = run(['--host', 'other.example.com']);
  expect(again.status).toBe(0);
  expect(again.text).toContain('沿用原来的设置');
  expect(settings()).toBe(before);
});

it('终端里导出过同名变量时，仍以 .env 为准', () => {
  const env = { DB_PASSWORD: 'shell-', DATA_DIR: '/shell', COMPOSE_PROJECT_NAME: 'shell', PROJECT: 'shell' };
  expect(run([], undefined, env).status).toBe(0);
  const calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
  const leaked = readFileSync(join(root, 'leaked'), 'utf8').split('\n');
  const compose = calls.flatMap((c, i) => (c.startsWith('compose --env-file') ? [leaked[i]] : []));
  expect(compose.length).toBeGreaterThan(1);
  expect(compose.join('')).toBe('');
  const status = spawnSync(join(dir, 'mech-design'), ['status'], { encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin`, ...env } });
  expect(status.status).toBe(0);
  expect(readFileSync(join(root, 'leaked'), 'utf8').split('\n').at(-2)).toBe('');
});

it('重复运行时用 --cert 更换证书；文件不对时保留原来的', () => {
  const certs = join(root, 'certs');
  mkdirSync(certs);
  const put = (text: string) => { for (const f of ['fullchain.pem', 'privkey.pem']) writeFileSync(join(certs, f), text); };
  put('old');
  expect(run(['--cert', certs]).text).toContain('https://');
  put('new');
  expect(run(['--cert', certs]).text).toContain('已更换证书');
  expect(run(['--cert', root]).text).toContain('证书没有更换');
  expect(readFileSync(join(dir, 'data/certs/privkey.pem'), 'utf8')).toBe('new');
});

it('发布的脚本用那一版的镜像；源代码里的没有指明时说明原因', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  const bare = (script: string) => spawnSync('sh', ['-s', '--', '--yes', '--skip-net-check', '--dir', dir, '--port', '48123'], { input: script, encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root, MECH_BIN_DIR: join(root, 'bin') } });
  expect(bare(source).stderr).toContain('没有指明用哪一版程序');
  expect(existsSync(dir)).toBe(false);
  const released = source.replace(/^RELEASE_IMAGE=''$/m, "RELEASE_IMAGE='example/app:v1.2.3'");
  expect(released).not.toBe(source);
  expect(bare(released).status).toBe(0);
  expect(settings()).toContain("IMAGE='example/app:v1.2.3'");
});

it('没有启动成功时，再运行会换成这次的程序，密码不变；装成功以后不换，并写明', () => {
  writeFileSync(join(root, 'broken'), '');
  expect(run().text).toContain('没有启动成功');
  const password = /^DB_PASSWORD=.*$/m.exec(settings())![0];
  rmSync(join(root, 'broken'));
  expect(run(['--image', 'fixed']).status).toBe(0);
  expect(settings()).toContain("IMAGE='fixed'");
  expect(settings()).toContain(password);
  expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
  expect(run(['--image', 'newer']).text).toContain('仍使用 fixed，没有换成 newer');
  expect(settings()).toContain("IMAGE='fixed'");
});

it('有数据库却没有它的密码时不安装，免得换了密码打不开', () => {
  mkdirSync(join(dir, 'data/db/base'), { recursive: true });
  const { status, text } = run();
  expect(status).toBe(1);
  expect(text).toContain('里已有数据库');
  expect(existsSync(join(dir, '.env'))).toBe(false);
});

it('端口被占用时写明怎么解决', async () => {
  taken = createServer();
  const port = await new Promise<number>((done) => taken!.listen(0, () => done((taken!.address() as { port: number }).port)));
  const { status, text } = run(['--port', String(port)]);
  expect(status).toBe(1);
  expect(text).toContain(`端口 ${port} 已被`);
  expect(existsSync(dir)).toBe(false);
});

it.each([
  ['Docker 太旧', () => docker('20.10.0'), [], '版本太旧'],
  ['硬盘不够', () => disk('3'), [], '硬盘只剩 3 GB'],
  ['访问地址带了端口', () => {}, ['--host', 'a.example.com:8443'], '只能填域名或 IP'],
  ['代理在本机上', () => {}, ['--proxy', 'http://127.0.0.1:3128'], '容器里连不上'],
  ['访问地址带了 http://', () => {}, ['--host', 'http://a'], '只能填域名或 IP'],
  ['端口不是数字', () => {}, ['--port', '80a'], '端口 80a 不正确'],
  ['数据目录带引号', () => {}, ['--data', "/a'b"], '不能有单引号'],
  ['数据目录不是完整路径', () => {}, ['--data', 'data'], '以 / 开头'],
  ['证书目录里没有证书', () => {}, ['--cert', '/'], '没有能读取的 fullchain.pem'],
  ['代理没有写 http://', () => {}, ['--proxy', '10.0.0.5:3128'], '代理地址须以'],
  ['选项写错', () => {}, ['--prot', '1'], '不认识的选项 --prot'],
  ['选项后面没有内容', () => {}, ['--host'], '--host 后面没有填写内容'],
] as const)('%s 时说明原因，不改动服务器', (_, prepare, args, message) => {
  prepare();
  const { status, text } = run([...args]);
  expect(status).toBe(1);
  expect(text).toContain(message);
  expect(existsSync(dir)).toBe(false);
});

it('没有下载全的脚本什么也不做', () => {
  const whole = readFileSync(SCRIPT, 'utf8');
  for (const part of [0.3, 0.6, 0.95]) expect(run([], whole.slice(0, whole.length * part)).text).not.toContain('检查服务器');
  expect(existsSync(join(root, 'calls'))).toBe(false);
  expect(existsSync(dir)).toBe(false);
});
