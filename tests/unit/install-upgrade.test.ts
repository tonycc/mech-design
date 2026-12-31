import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCRIPT, calls, dir, manage, mark, root, run, settings, useInstaller } from '../install.ts';

useInstaller();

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
