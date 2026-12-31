import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT = join(import.meta.dirname, '../../deploy/install.sh');
const SERVER = join(import.meta.dirname, '../../deploy/server');
// 每条都要启动很多子进程，机器忙时很慢
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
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
  *' up '*' db') ;;
  *'stop -t 3600 jobs') while [ -e '${root}/busy' ]; do sleep 0.1; done ;;
  *'--status running'*) [ ! -e '${root}/unstoppable' ] || echo portal ;;
  *'select exists'*) [ ! -e '${root}/accounts' ] || echo t ;;
  *' up '*) [ ! -e '${root}/broken' ] && ! grep -qs "^IMAGE='bad'" "$3" ;;
  *'ps -aq jobs') echo jobs ;;
  inspect*) if [ -e '${root}/jobs-broken' ]; then echo 'true 3'; else echo 'true 0'; fi ;;
  *'backup.ts --check') [ ! -e '${root}/newer' ] || { echo '现有的数据来自更新的版本' >&2; exit 1; } ;;
  *backup.ts) [ ! -e '${root}/full' ] || { echo '备份位置的硬盘满了' >&2; exit 1; }; echo 20261228-020005 ;;
  *'restore.ts --check '*) [ ! -e '${root}/damaged' ] || { echo '备份不完整' >&2; exit 1; } ;;
  *restore.ts*) [ ! -e '${root}/stuck' ] || { echo '数据库没有恢复' >&2; exit 1; } ;;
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
const run = (args: string[] = [], script = readFileSync(SCRIPT, 'utf8'), env: Record<string, string> = {}, net = ['--skip-net-check']) => {
  const r = spawnSync('sh', ['-s', '--', '--yes', ...net, '--image', 'example', '--dir', dir, '--port', '48123', ...args], { input: script, encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root, MECH_BIN_DIR: join(root, 'bin'), MECH_SETTLE: '0.2', ...env } });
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

const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
const manage = (...args: string[]) => {
  const r = spawnSync(join(dir, 'mech-design'), args, { encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin` } });
  return { status: r.status, text: r.stdout + r.stderr };
};
const mark = (name: string) => writeFileSync(join(root, name), '');

describe('升级', () => {
  beforeEach(() => {
    expect(run(['--image', 'app:v1.2.0']).status).toBe(0);
    rmSync(join(root, 'calls'));
  });

  it('等任务做完，停下后备份，再换新版；设置和密码不变', () => {
    const before = settings();
    const { status, text } = run(['--image', 'app:v1.10.0']);
    expect(text).toContain('已升级到 app:v1.10.0');
    expect(status).toBe(0);
    expect(settings()).toBe(before.replace('v1.2.0', 'v1.10.0'));
    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
    expect(existsSync(join(dir, '.upgrade'))).toBe(false);
    const order = ['stop -t 3600 jobs', 'stop portal jobs', 'scripts/backup.ts', ' up '].map((x) => calls().findIndex((c) => c.includes(x) && !c.includes('--check')));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
  });

  it.each([
    ['新版启动不了', 'bad', () => {}],
    ['新版的后台任务反复重启', 'app:v2.0.0', () => mark('jobs-broken')],
  ])('%s 时恢复内容，退回旧版', (_, image, prepare) => {
    const before = settings();
    prepare();
    const { status, text } = run(['--image', image]);
    expect(status).toBe(1);
    expect(text).toContain('已退回 app:v1.2.0');
    expect(settings()).toBe(before);
    expect(calls().some((c) => c.includes('scripts/restore.ts 20261228-020005'))).toBe(true);
    expect(existsSync(join(dir, '.upgrade'))).toBe(false);
  });

  it('没有退回成功的，不能直接启动；再运行时先退回', () => {
    mark('stuck');
    expect(run(['--image', 'bad']).text).toContain('没有退回成功，内容都在备份 20261228-020005 里');
    expect(manage('start')).toMatchObject({ status: 1, text: expect.stringContaining('没有做完') });
    rmSync(join(root, 'stuck'));
    const { status, text } = run(['--image', 'app:v1.3.0']);
    expect(text).toMatch(/已退回 app:v1\.2\.0[^]*已升级到 app:v1\.3\.0/);
    expect(status).toBe(0);
  });

  it.each([
    ['备份没有成功', 'app:v2.0.0', () => mark('full'), '备份位置的硬盘满了'],
    ['数据来自更新的版本', 'app', () => mark('newer'), '来自更新的版本'],
    ['换成更早的版本', 'app:v1.1.9', () => {}, '不能换成更早的 v1.1.9'],
  ])('%s 时不升级', (_, image, prepare, message) => {
    const before = settings();
    prepare();
    const { status, text } = run(['--image', image]);
    expect(status).toBe(1);
    expect(text).toContain(message);
    expect(settings()).toBe(before);
    expect(calls().some((c) => c.includes('restore.ts'))).toBe(false);
  });

  /** 开始升级，停在等任务做完那里 */
  const waiting = async (signal: NodeJS.Signals) => {
    mark('busy');
    const child = spawn('sh', ['-s', '--', '--yes', '--skip-net-check', '--image', 'app:v2.0.0', '--dir', dir], { env: { PATH: `${root}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root, MECH_BIN_DIR: join(root, 'bin'), MECH_SETTLE: '0.2' } });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    child.stdin.end(readFileSync(SCRIPT, 'utf8'));
    await vi.waitFor(() => expect(calls().some((c) => c.includes('stop -t 3600 jobs'))).toBe(true), 20_000);
    const closed = new Promise((done) => child.on('close', done));
    child.kill(signal);
    await closed;
    return text;
  };
  const backedUp = () => calls().some((c) => c.endsWith('scripts/backup.ts'));

  it('升级时断开连接，后台照样做完；再运行时接着显示进度', async () => {
    await waiting('SIGHUP');
    expect(manage('start')).toMatchObject({ status: 1, text: expect.stringContaining('正在升级') });
    setTimeout(() => rmSync(join(root, 'busy')), 0);
    await new Promise((done) => setTimeout(done, 50));
    const { status, text } = run(['--image', 'app:v2.0.0']);
    expect(text).toMatch(/已升级到 app:v2\.0\.0|已经是 app:v2\.0\.0/);
    expect(status).toBe(0);
    expect(calls().filter((c) => c.endsWith('scripts/backup.ts')).length).toBe(1);
    expect(settings()).toContain("IMAGE='app:v2.0.0'");
  });

  it('等任务做完时可以取消，任务做完后原来的版本接着运行', async () => {
    expect(await waiting('SIGINT')).toContain('已取消，仍使用原来的版本');
    const before = calls().length;
    rmSync(join(root, 'busy'));
    await vi.waitFor(() => expect(readFileSync(join(dir, '.upgrade.status'), 'utf8')).toBe('1\n'), 20_000);
    expect(calls().slice(before).some((c) => c.includes(' up -d'))).toBe(true);
    expect(backedUp()).toBe(false);
    expect(settings()).toContain("IMAGE='app:v1.2.0'");
    expect(manage('start').status).toBe(0);
  });

  it('门户停不下来时不备份也不更换', () => {
    mark('unstoppable');
    expect(run(['--image', 'app:v2.0.0']).text).toContain('停不下来，没有升级，仍使用原来的版本');
    expect(backedUp()).toBe(false);
  });

  it('没有记下装成功过，但已经建了账号的，也先备份再升级', () => {
    rmSync(join(dir, '.installed'));
    mark('accounts');
    expect(run(['--image', 'app:v2.0.0']).text).toContain('已升级到 app:v2.0.0');
    expect(backedUp()).toBe(true);
  });

  it('已经是这一版的不升级', () => {
    expect(run(['--image', 'app:v1.2.0']).text).toContain('已经是 app:v1.2.0');
    expect(calls().some((c) => c.includes('backup.ts'))).toBe(false);
  });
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
  const curl = (blocked: string) => {
    writeFileSync(join(root, 'bin/curl'), `#!/bin/sh\ncase "$*" in *${blocked}*) exit 7 ;; esac\nexit 0\n`);
    chmodSync(join(root, 'bin/curl'), 0o755);
  };
  curl('patents.google.com');
  const blocked = run([], undefined, {}, []);
  expect(blocked.text).toContain('不能访问 patents.google.com');
  expect(blocked.status).not.toBe(0);
  curl('patentimages');
  const partly = run([], undefined, {}, []);
  expect(partly.text).toContain('不能访问 patentimages.storage.googleapis.com');
  expect(partly.status).toBe(0);
});
