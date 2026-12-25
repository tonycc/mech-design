import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { jobRunner } from '../../scripts/job-runner.ts';

let dir: string;
let said: string[];
let published: number;
let runner: ReturnType<typeof jobRunner>;
const RENEWED = '后台任务已换用新代码';
const STOPPED = '后台任务已停止。改好代码并保存后会自动重启';
const WAITING = '正在运行的任务做完后，换用新代码';

/** 代替 jobs.ts：开始后做一个 work 毫秒的任务，做完再看要不要退出 */
const code = (version: string, work = 0, ending = 'process.send("published"); process.send("done", () => process.exit());') => `
  const { appendFileSync } = require('node:fs');
  const log = (what) => appendFileSync(${JSON.stringify(join(dir, 'log'))}, what + ' ${version}\\n');
  let finish = false, busy = true;
  const end = () => { log('退出'); ${ending} };
  process.on('message', (m) => {
    if (m === 'finish') { finish = true; if (!busy) end(); return; }
    log('开始');
    setTimeout(() => { busy = false; log('做完'); if (finish) end(); }, ${work});
  });
  process.on('disconnect', () => process.exit());
  process.send('ready');`;
const save = (content: string) => writeFileSync(join(dir, 'jobs.cjs'), content);
const log = async () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n');
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 8000, interval: 20 });
const quiet = () => new Promise((resolve) => setTimeout(resolve, 400));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mech-jobs-'));
  writeFileSync(join(dir, 'log'), '');
  said = [];
  published = 0;
  runner = jobRunner({ script: join(dir, 'jobs.cjs'), env: process.env, onPublish: () => published++, restartMs: 100, say: (_, message) => said.push(message) });
});
afterEach(() => {
  runner.stop();
  rmSync(dir, { recursive: true, force: true });
});

it('空闲时改代码，马上换用新代码', async () => {
  save(code('旧'));
  runner.start();
  await until(async () => expect(await log()).toEqual(['开始 旧', '做完 旧']));
  save(code('新'));
  runner.reload();
  await until(async () => expect(await log()).toEqual(['开始 旧', '做完 旧', '退出 旧', '开始 新', '做完 新']));
  expect(said).toEqual([RENEWED]);
});

it('正在运行的任务做完再换；期间改几次都只换一次，用最后的代码；退出前发布的也刷新页面', async () => {
  save(code('旧', 1500));
  runner.start();
  await until(async () => expect(await log()).toEqual(['开始 旧']));
  for (const version of ['中', '新']) {
    save(code(version));
    runner.reload();
  }
  await until(async () => expect(await log()).toEqual(['开始 旧', '做完 旧', '退出 旧', '开始 新', '做完 新']));
  await quiet();
  expect([said, published]).toEqual([[WAITING, RENEWED], 1]);
});

it('代码写错时只说一次，不反复重启；改好保存后恢复', async () => {
  save(code('旧'));
  runner.start();
  await until(async () => expect(await log()).toContain('做完 旧'));
  // 故意出错：一加载就退出
  save('process.exit(1)');
  runner.reload();
  await until(() => expect(said).toEqual([STOPPED]));
  await quiet();
  expect(said).toEqual([STOPPED]);
  save(code('新'));
  runner.reload();
  await until(async () => expect(await log()).toContain('做完 新'));
  expect(said).toEqual([STOPPED, RENEWED]);
});

it('加载时卡住的，改好保存后直接换掉', async () => {
  save('require("node:fs").writeFileSync(__dirname + "/log", "卡住\\n"); for (;;);');
  runner.start();
  await until(async () => expect(await log()).toEqual(['卡住']));
  save(code('新'));
  runner.reload();
  await until(async () => expect(await log()).toContain('做完 新'));
  expect(said).toEqual([RENEWED]);
});

it('旧进程收尾时崩溃，照样换用新代码', async () => {
  save(code('旧', 0, 'process.exit(1);'));
  runner.start();
  await until(async () => expect(await log()).toContain('做完 旧'));
  save(code('新'));
  runner.reload();
  await until(async () => expect(await log()).toContain('做完 新'));
  expect(said).toEqual([RENEWED]);
});

it('运行中意外退出的自动重启，接连不行才停下，保存代码后恢复', async () => {
  const CRASHED = '后台任务意外停止，0.1 秒后自动重启';
  // 第一次开始后崩溃，以后正常
  const crashing = (when: string) => `const n = require('node:fs').readFileSync(${JSON.stringify(join(dir, 'log'))}, 'utf8').split('开始').length;
    process.on('message', () => { if (${when}) setTimeout(() => process.exit(1), 50); });`;
  save(crashing('n === 1') + code('旧', 200));
  runner.start();
  await until(async () => expect(await log()).toEqual(['开始 旧', '开始 旧', '做完 旧']));
  expect(said).toEqual([CRASHED]);
  save(crashing('true') + code('坏', 200));
  runner.reload();
  await until(() => expect(said).toEqual([CRASHED, RENEWED, CRASHED, CRASHED, CRASHED, STOPPED]));
  await quiet();
  expect((await log()).filter((l) => l === '开始 坏')).toHaveLength(4);
  save(code('新'));
  runner.reload();
  await until(async () => expect(await log()).toContain('做完 新'));
});

it('等待自动重启时停止，不再启动', async () => {
  save('process.on("message", () => process.exit(1)); process.send("ready");');
  runner.start();
  await until(() => expect(said).toHaveLength(1));
  runner.stop();
  await quiet();
  expect(said).toHaveLength(1);
});

it('启动以前的改动不会提前运行任务；停止后立即结束，不再启动', async () => {
  save(code('旧', 600));
  runner.reload();
  await quiet();
  expect(await log()).toEqual(['']);
  runner.start();
  await until(async () => expect(await log()).toEqual(['开始 旧']));
  runner.reload();
  runner.stop();
  runner.reload();
  runner.start();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect([await log(), said]).toEqual([['开始 旧'], []]);
});
