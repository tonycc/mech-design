import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DataSourceSettings, DataSourceUpdate } from '@mech-design/shared';
import { REPO } from '../library.ts';

const good = { intervalSeconds: 5, retries: 3, state: 'enabled' };
const problems = (change: object) => {
  const r = DataSourceSettings.safeParse({ ...good, ...change });
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}：${i.message}`);
};

it('填写完整的通过，可以不重试', () => {
  expect(problems({})).toEqual([]);
  expect(problems({ retries: 0, state: 'disabled' })).toEqual([]);
});
const bad: [string, object, string][] = [
  ['没有间隔', { intervalSeconds: null }, 'intervalSeconds：间隔须为整数'],
  ['间隔为 0', { intervalSeconds: 0 }, 'intervalSeconds：间隔至少 1 秒'],
  ['间隔不是整数', { intervalSeconds: 1.5 }, 'intervalSeconds：间隔须为整数'],
  ['间隔太长', { intervalSeconds: 86_401 }, 'intervalSeconds：间隔最多 86400 秒'],
  ['没有重试次数', { retries: null }, 'retries：重试次数须为整数'],
  ['重试为负数', { retries: -1 }, 'retries：重试次数为 0 到 10'],
  ['重试不是整数', { retries: 1.5 }, 'retries：重试次数须为整数'],
  ['重试超过 10 次', { retries: 11 }, 'retries：重试次数为 0 到 10'],
  ['状态不认识', { state: 'to_confirm' }, 'state：没有选择状态'],
];
it.each(bad)('%s会报错', (_name, change, message) => {
  expect(problems(change)).toEqual([message]);
});
it('不能改名称和地址', () => {
  expect(problems({ url: 'https://example.test' })).toHaveLength(1);
});

it('修改时没有版本会报错', () => {
  expect(DataSourceUpdate.safeParse({ revision: 1, settings: good }).success).toBe(true);
  for (const wrong of [{ settings: good }, { revision: 0, settings: good }, { revision: 1.5, settings: good }]) expect(DataSourceUpdate.safeParse(wrong).success).toBe(false);
});
it.each([[['--custom', '--name', 'x'], '指明写给哪一套'], [['--only', 'x'], '--only 只能是']])('生成迁移的参数 %j 会报错', (args, message) => {
  const { status, stderr } = spawnSync(process.execPath, [join(REPO, 'packages/server/scripts/generate.ts'), ...args], { encoding: 'utf8' });
  expect(status).not.toBe(0);
  expect(stderr).toContain(message);
});
