import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCRIPT, calls, dir, disk, docker, fake, manage, mark, root, run, settings, useInstaller } from '../install.ts';

useInstaller();
let taken: Server | undefined;
afterEach(async () => {
  await new Promise((done) => (taken ? taken.close(done) : done(null)));
  taken = undefined;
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

it('没有启动成功时，再运行会换成这次的程序，密码不变', () => {
  writeFileSync(join(root, 'broken'), '');
  expect(run().text).toContain('没有启动成功');
  const password = /^DB_PASSWORD=.*$/m.exec(settings())![0];
  rmSync(join(root, 'broken'));
  expect(run(['--image', 'fixed']).status).toBe(0);
  expect(settings()).toContain("IMAGE='fixed'");
  expect(settings()).toContain(password);
  expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
});

it('备份目录只有管理员能进；换位置时改好设置，路径不对的不改', () => {
  expect(run(['--backup', join(root, 'a')]).status).toBe(0);
  for (const d of ['a/mech-design-server', 'a/mech-design-server/store']) expect(statSync(join(root, d)).mode & 0o777).toBe(0o700);
  expect(manage('backup-dir', 'relative').status).toBe(1);
  expect(settings()).toContain(`BACKUP_DIR='${join(root, 'a')}'`);
  expect(manage('backup-dir', join(root, 'b & c')).text).toContain('编号 20261228-020005');
  expect(settings()).toContain(`BACKUP_DIR='${join(root, 'b & c')}'`);
});

describe('恢复', () => {
  const place = () => join(root, 'nas');
  const restore = (...args: string[]) => run(['--restore', place(), ...args]);
  beforeEach(() => {
    for (const at of ['20261227-020000', '20261228-020005']) {
      const one = join(place(), 'mech-design-server/store', at);
      mkdirSync(one, { recursive: true });
      writeFileSync(join(one, 'settings.env'), `HTTP_HOST='kept.example.com'\nHTTP_PORT='48124'\nDATA_DIR='${dir}/data'\nBACKUP_KEEP_DAYS='7'\nOUTBOUND_PROXY=''\nOUTBOUND_NO_PROXY='a.example.com'\nTZ='Asia/Tokyo'\nMODEL_KEY_SECRET='kept'\n`);
    }
  });

  it('沿用备份里的设置和主密钥，恢复最近一次后启动', () => {
    const { status, text } = restore();
    expect(text).toContain('http://kept.example.com:48123');
    expect(status).toBe(0);
    for (const line of ["MODEL_KEY_SECRET='kept'", "BACKUP_KEEP_DAYS='7'", "OUTBOUND_NO_PROXY='a.example.com'", "TZ='Asia/Tokyo'", `BACKUP_DIR='${place()}'`]) expect(settings()).toContain(line);
    expect(settings()).toMatch(/^DB_PASSWORD='[0-9a-f]{48}'$/m);
    expect(calls().some((c) => c.endsWith('scripts/restore.ts 20261228-020005'))).toBe(true);
    expect(existsSync(join(dir, '.restoring'))).toBe(false);
    expect(restore().text).toContain('不能恢复到这里');
  });

  it('恢复到一半的不能启动，再运行时接着恢复指定的那一次', () => {
    mark('stuck');
    expect(restore('--at', '20261227-020000').text).toContain('没有恢复成功');
    expect(manage('start').status).toBe(1);
    rmSync(join(root, 'stuck'));
    expect(run().status).toBe(0);
    expect(calls().filter((c) => c.endsWith('scripts/restore.ts 20261227-020000')).length).toBe(2);
  });

  it.each([
    ['备份不完整', () => mark('damaged'), [], '备份不完整'],
    ['没有这一次', () => {}, ['--at', '20200101-000000'], '没有编号为 20200101-000000 的备份'],
    ['不是备份位置', () => rmSync(place(), { recursive: true }), [], '没有 mech-design-server 的备份'],
  ] as const)('%s 时不恢复，不改动服务器', (_, prepare, args, message) => {
    prepare();
    const { status, text } = restore(...args);
    expect(status).toBe(1);
    expect(text).toContain(message);
    expect(existsSync(dir)).toBe(false);
  });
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
  ['从源代码构建又指明镜像', () => {}, ['--build'], '只能用一个'],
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

it('专利网站不通时不装；只有存放专利 PDF 的网站不通时照常安装，并说明要放行哪个地址', () => {
  fake('curl');
  const curl = (blocked: string) => writeFileSync(join(root, 'blocked'), blocked);
  curl('patents.google.com');
  const blocked = run([], undefined, {}, []);
  expect(blocked.text).toContain('不能访问 patents.google.com');
  expect(blocked.status).not.toBe(0);
  curl('patentimages');
  const partly = run([], undefined, {}, []);
  expect(partly.text).toContain('不能访问 patentimages.storage.googleapis.com');
  expect(partly.status).toBe(0);
});
