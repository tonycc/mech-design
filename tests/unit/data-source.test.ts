import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DataSourceInput, DataSourceUpdate, fetchBlocker } from '@mech-design/shared';
import { loadSourceKeys } from '../../scripts/source-keys.ts';
import { REPO } from '../library.ts';

const good = {
  name: '示例库', kind: 'patent', region: '各国', url: 'https://example.test/patents', uses: ['fetch'], method: 'by_number',
  intervalSeconds: 5, retries: 3, keyVariable: null, state: 'enabled',
};
const problems = (change: object) => {
  const r = DataSourceInput.safeParse({ ...good, ...change });
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}：${i.message}`);
};

it('填写完整的通过；不用于抓取的可以不填地址、间隔和重试', () => {
  expect(problems({})).toEqual([]);
  expect(problems({ retries: 0 })).toEqual([]);
  expect(problems({ uses: ['search'], method: 'import_list', url: '', intervalSeconds: null, retries: null })).toEqual([]);
  expect(problems({ method: 'api', keyVariable: 'SOURCE_KEY_DEMO' })).toEqual([]);
});
it('检索地址里的普通参数不当成密钥', () => {
  for (const query of ['?keyword=x', '?author=x', '?design=x', '?monkey=x', '?sort_key=date', '#/author/x', '#key-features', '#/auth/login', '#/list?author=x']) expect(problems({ url: `https://example.test/${query}` })).toEqual([]);
});
it('用途去重，并按固定顺序保存', () => {
  expect(DataSourceInput.parse({ ...good, uses: ['register', 'fetch', 'fetch'] }).uses).toEqual(['fetch', 'register']);
});

const bad: [string, object, string][] = [
  ['名称太长', { name: '长'.repeat(61) }, 'name：名称最多 60 个字'],
  ['名称含控制字符', { name: 'a\u0000b' }, 'name：名称里有不能保存的控制字符'],
  ['地区太长', { region: '长'.repeat(61) }, 'region：地区最多 60 个字'],
  ['地区含控制字符', { region: 'a\u0000b' }, 'region：地区里有不能保存的控制字符'],
  ['地址太长', { url: `https://example.test/${'x'.repeat(500)}` }, 'url：地址最多 500 个字'],
  ['地址含控制字符', { url: 'https://example.test/a\u0000b' }, 'url：地址里有不能保存的控制字符'],
  ['间隔太长', { intervalSeconds: 86_401 }, 'intervalSeconds：间隔最多 86400 秒'],
  ['重试为负数', { retries: -1 }, 'retries：重试次数为 0 到 10'],
  ['重试不是整数', { retries: 1.5 }, 'retries：重试次数须为整数'],
  ['变量名太长', { method: 'api', keyVariable: `SOURCE_KEY_${'X'.repeat(90)}` }, 'keyVariable：变量名最多 100 个字'],
  ['内容不认识', { kind: 'x' }, 'kind：没有选择内容'],
  ['用途不认识', { uses: ['x'] }, 'uses.0：用途不正确'],
  ['获取方式不认识', { method: 'x' }, 'method：没有选择获取方式'],
  ['名称为空', { name: '  ' }, 'name：没有填写名称'],
  ['没选用途', { uses: [] }, 'uses：至少选一项用途'],
  ['抓取却只能人工获取', { method: 'import_list' }, 'method：用于抓取时'],
  ['抓取没有地址', { url: '' }, 'url：用于抓取时须填写地址'],
  ['抓取没有间隔', { intervalSeconds: null }, 'intervalSeconds：用于抓取时须填写间隔'],
  ['抓取没有重试次数', { retries: null }, 'retries：用于抓取时须填写重试次数'],
  ['间隔为 0', { intervalSeconds: 0 }, 'intervalSeconds：间隔至少 1 秒'],
  ['间隔不是整数', { intervalSeconds: 1.5 }, 'intervalSeconds：间隔须为整数'],
  ['重试超过 10 次', { retries: 11 }, 'retries：重试次数为 0 到 10'],
  ['地址不完整', { url: 'example.test' }, 'url：地址不完整'],
  ['地址不是网页', { url: 'javascript:alert(1)' }, 'url：地址须以'],
  ['地址带账号密码', { url: 'https://u:hidden@example.test' }, 'url：地址里不能带账号和密码'],
  ['地址带密钥', { url: 'https://example.test/?api_key=hidden' }, 'url：地址里不能带密钥'],
  ['地址带驼峰写法的密钥', { url: 'https://example.test/?apiKey=hidden' }, 'url：地址里不能带密钥'],
  ['地址带连写的密钥', { url: 'https://example.test/?q=1&apikey=hidden' }, 'url：地址里不能带密钥'],
  ['地址带签名', { url: 'https://example.test/?X-Amz-Signature=hidden' }, 'url：地址里不能带密钥'],
  ...['apitoken', 'APIToken', 'authkey', 'servicekey', 'consumerkey', 'subscriptionkey', 'Subscription-Key', 'client_secret', 'jwt', 'key'].map(
    (param): [string, object, string] => [`地址带 ${param}`, { url: `https://example.test/?${param}=hidden` }, 'url：地址里不能带密钥'],
  ),
  ['地址锚点的查询带密钥', { url: 'https://example.test/#/back?access_token=hidden' }, 'url：地址里不能带密钥'],
  ['地址锚点带密钥', { url: 'https://example.test/#access_token=hidden' }, 'url：地址里不能带密钥'],
  ['把密钥填进变量名', { method: 'api', keyVariable: 'hidden' }, 'keyVariable：填变量名，不填密钥'],
  ['变量名指向数据库密码', { method: 'api', keyVariable: 'DB_PASSWORD' }, 'keyVariable：填变量名'],
  ['不调接口却填了密钥变量', { keyVariable: 'SOURCE_KEY_DEMO' }, 'keyVariable：只有接口调取'],
  ['状态不认识', { state: 'on' }, 'state：没有选择状态'],
];
it.each(bad)('%s会报错，且不带出填写的内容', (_name, change, message) => {
  const found = problems(change).join('\n');
  expect(found).toContain(message);
  expect(found).not.toContain('hidden');
});

it('待确认、已停用、不用于抓取和缺密钥的都不能抓取', () => {
  const s = DataSourceInput.parse(good);
  expect(fetchBlocker(s, false)).toBeNull();
  expect(fetchBlocker({ ...s, state: 'to_confirm' }, true)).toContain('待确认');
  expect(fetchBlocker({ ...s, state: 'disabled' }, true)).toContain('已停用');
  expect(fetchBlocker({ ...s, uses: ['search'] }, true)).toContain('不含抓取');
  expect(fetchBlocker({ ...s, keyVariable: 'SOURCE_KEY_DEMO' }, false)).toContain('没有设置密钥变量 SOURCE_KEY_DEMO');
  expect(fetchBlocker({ ...s, keyVariable: 'SOURCE_KEY_DEMO' }, true)).toBeNull();
});

it('修改时没有版本会报错', () => {
  expect(DataSourceUpdate.safeParse({ revision: 1, source: good }).success).toBe(true);
  for (const wrong of [{ source: good }, { revision: 0, source: good }, { revision: 1.5, source: good }]) expect(DataSourceUpdate.safeParse(wrong).success).toBe(false);
});
it('只从文件读入数据源密钥，不带进数据库设置，已有的变量不覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mech-keys-'));
  try {
    writeFileSync(join(dir, '.env'), "DB_PASSWORD=x\nDATABASE_URL=y\nSOURCE_KEY_A='a#b${c'\nSOURCE_KEY_B=file\n");
    const env: NodeJS.ProcessEnv = { SOURCE_KEY_B: 'shell' };
    loadSourceKeys(join(dir, '.env'), env);
    expect(env).toEqual({ SOURCE_KEY_A: 'a#b${c', SOURCE_KEY_B: 'shell' });
    loadSourceKeys(join(dir, '没有这个文件'), env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it.each([[['--custom', '--name', 'x'], '指明写给哪一套'], [['--only', 'x'], '--only 只能是']])('生成迁移的参数 %j 会报错', (args, message) => {
  const { status, stderr } = spawnSync(process.execPath, [join(REPO, 'packages/server/scripts/generate.ts'), ...args], { encoding: 'utf8' });
  expect(status).not.toBe(0);
  expect(stderr).toContain(message);
});
