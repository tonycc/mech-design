import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '../../deploy/install.sh');
const SERVER = join(import.meta.dirname, '../../deploy/server');
let root: string;
let dir: string;
let taken: Server | undefined;

/** 假的 docker：只认安装脚本用到的命令 */
const docker = (version = '27.1.0') => {
  writeFileSync(join(root, 'bin/docker'), `#!/bin/sh
echo "$*" >>'${root}/calls'
case "$*" in
  version*) echo '${version}' ;;
  *'cat '*'/compose.yaml') cat '${SERVER}/compose.yaml' ;;
  *'cat '*'/mech-design') cat '${SERVER}/mech-design' ;;
  *setup-code.ts) echo ABCD-EFGH-JKMN-PQRS ;;
esac
`);
  chmodSync(join(root, 'bin/docker'), 0o755);
};
const run = (args: string[] = [], script = readFileSync(SCRIPT, 'utf8')) => {
  const r = spawnSync('sh', ['-s', '--', '--yes', '--skip-net-check', '--image', 'example', '--dir', dir, '--port', '48123', ...args], { input: script, encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root } });
  return { status: r.status, text: r.stdout + r.stderr };
};
const settings = () => readFileSync(join(dir, '.env'), 'utf8');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mech-install-'));
  dir = join(root, 'srv/mech');
  mkdirSync(join(root, 'bin'));
  docker();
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
