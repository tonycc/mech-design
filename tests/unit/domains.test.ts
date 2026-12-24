import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMAIN_ASSETS, inspectDomain } from '@mech-design/engine';
import { Copy, DEMO, DOMAIN, REPO } from '../library.ts';

const problems = async (root: string) => (await inspectDomain(join(root, DOMAIN))).problems.map((p) => `${p.asset}  ${p.message}`).join('\n');

it('9 项资产齐全的领域包可以挂载', async () => {
  expect(await inspectDomain(join(DEMO, DOMAIN))).toEqual({ domainId: 'demo-hinge', mountable: true, problems: [] });
});

it('首个领域包品类未定，逐项列出缺什么，不能挂载', async () => {
  const report = await inspectDomain(join(REPO, 'domains/fishing-reel-gear'));
  expect(report.mountable).toBe(false);
  expect(new Set(report.problems.map((p) => p.asset))).toEqual(new Set(DOMAIN_ASSETS));
  expect(report.problems.filter((p) => p.asset === 'records 与 wiki').map((p) => p.message)).toEqual(['wiki/ 缺失或为空']);
});

describe('有问题的领域包不能挂载', () => {
  let copy: Copy;
  beforeEach(() => { copy = new Copy(); });
  afterEach(() => copy.dispose());

  const files = ['domain_schema.yaml', 'metrics_and_test_methods.yaml', 'solver_manifest.yaml', 'goal_to_brief_rules.yaml', 'overlay.md', 'domain_redlines.yaml', 'solvers', 'brief_templates', 'records', 'wiki'];
  it.each(files)('缺少 %s', async (file) => {
    expect(await problems(copy.remove(`${DOMAIN}/${file}`).root)).toMatch(/缺失/);
  });

  const cases: [string, string, (d: any) => void, string][] = [
    ['数值参数没有单位', 'domain_schema.yaml', (d) => { delete d.parameters[0].unit; }, '数值参数必须写单位'],
    ['单位不合法', 'metrics_and_test_methods.yaml', (d) => { d.metrics[0].unit = 'inch'; }, '不在允许的单位表内'],
    ['尺寸链引用不存在的参数', 'domain_schema.yaml', (d) => { d.dimension_chains[0].parameters[0] = 'x'; }, '不存在的参数 x'],
    ['结构选项引用不存在的部位', 'domain_schema.yaml', (d) => { d.structure_options[0].component_slots = ['x']; }, '不存在的功能部位 x'],
    ['故障现象编号重复', 'domain_schema.yaml', (d) => { d.symptom_tags.push(d.symptom_tags[0]); }, '故障现象编号 leaf_sagging 重复'],
    ['指标引用不存在的红线', 'metrics_and_test_methods.yaml', (d) => { d.metrics[0].redlines = ['RL-PIN-99']; }, '不存在的红线 RL-PIN-99'],
    ['红线模板填了值', 'domain_redlines.yaml', (d) => { d.redlines[0].value = 3; }, '产品自带的模板不能填值'],
    ['求解器声明了不存在的指标', 'solver_manifest.yaml', (d) => { d.solvers[0].metrics.push('x'); }, '不存在的指标 x'],
    ['求解器自检结果不对', 'solver_manifest.yaml', (d) => { d.solvers[0].self_test.expected.clearance = 1; }, '自检不通过'],
    ['自检没有核对全部指标', 'solver_manifest.yaml', (d) => { d.solvers[0].self_test.expected = {}; }, '没有核对指标 clearance'],
    ['求解器文件不存在', 'solver_manifest.yaml', (d) => { d.solvers[0].entry = 'solvers/none.ts'; }, 'solvers/none.ts 文件缺失'],
    ['容差对其中一个指标过宽', 'solver_manifest.yaml', (d) => { Object.assign(d.solvers[0].self_test, { expected: { clearance: 0.05, force: 2000 }, tolerance: 1 }); }, '容差 1 过宽：指标 clearance 的期望值为 0.05，容差最多 0.00005（期望值的 0.1%）'],
    ['期望值为 0 时容差过宽', 'solver_manifest.yaml', (d) => { Object.assign(d.solvers[0].self_test, { input: { pin_diameter: 5, hole_diameter: 5 }, expected: { clearance: 0 } }); }, '指标 clearance 的期望值为 0，容差最多 1e-9'],
    ['容差为无穷大', 'solver_manifest.yaml', (d) => { d.solvers[0].self_test.tolerance = Infinity; }, 'tolerance：容差应为大于 0 的有限数值'],
    ['容差为 NaN', 'solver_manifest.yaml', (d) => { d.solvers[0].self_test.tolerance = NaN; }, 'tolerance：容差应为大于 0 的有限数值'],
    ['容差为 0', 'solver_manifest.yaml', (d) => { d.solvers[0].self_test.tolerance = 0; }, 'tolerance：容差应为大于 0 的有限数值'],
    ['期望值为 NaN', 'solver_manifest.yaml', (d) => { d.solvers[0].self_test.expected.clearance = NaN; }, 'expected.clearance：期望值应为有限数值'],
    ['可信等级超出范围', 'solver_manifest.yaml', (d) => { d.solvers[0].tier = 5; }, 'solvers.0.tier'],
  ];
  it.each(cases)('%s', async (_name, file, change, message) => {
    expect(await problems(copy.edit(`${DOMAIN}/${file}`, change).root)).toContain(message);
  });

  it.each(['', '# 待补\n', '{}', '[]', 'rules: []', 'rules: [{id: null, when: ""}]', '&a [*a]'])('规则没有实质内容：%j', async (content) => {
    expect(await problems(copy.write(`${DOMAIN}/goal_to_brief_rules.yaml`, content).root)).toMatch(/^goal_to_brief_rules\.yaml {2}(文件是空的|规则是空的)/);
  });

  it.each([['a.md', ''], ['a.md', ' \n\t'], ['a.md', '<!-- 待补 -->\n'], ['a.md', '#\n---\n'], ['a.yaml', '# 待补\n'], ['a.yaml', 'fields: []'], ['a.json', '{}'], ['a.txt', '\n']])('模板 %s 没有实质内容：%j', async (file, content) => {
    expect(await problems(copy.write(`${DOMAIN}/brief_templates/${file}`, content).root)).toMatch(new RegExp(`^brief_templates {2}${file} 没有实质内容.*$`));
  });

  it('overlay.md 只有注释', async () => {
    expect(await problems(copy.write(`${DOMAIN}/overlay.md`, '<!-- 待补 -->').root)).toContain('overlay.md  没有实质内容');
  });

  it.each(['solvers', 'records', 'wiki', 'brief_templates'])('%s 里只有空的子目录', async (folder) => {
    copy.remove(`${DOMAIN}/${folder}`);
    mkdirSync(copy.path(`${DOMAIN}/${folder}/sub`), { recursive: true });
    expect(await problems(copy.root)).toContain('缺失或为空');
  });

  it.each(['records', 'wiki'])('%s 里的文件都是空的', async (folder) => {
    copy.remove(`${DOMAIN}/${folder}`);
    mkdirSync(copy.path(`${DOMAIN}/${folder}`));
    expect(await problems(copy.write(`${DOMAIN}/${folder}/a.md`, '').root)).toContain(`${folder}/ 里的文件都没有实质内容：a.md`);
  });

  const solver = 'solvers/clearance.ts';
  it.each([
    ['提前退出', 'export const solve = () => process.exit(0);', '没有给出结果进程就退出了（退出码 0）'],
    ['导入时退出', 'process.exit(3);', '没有给出结果进程就退出了（退出码 3）'],
    ['没有导出 solve', 'export const other = 1;', '没有导出 solve 函数'],
    ['计算时抛错', "export const solve = () => { throw new Error('缺少输入'); };", '自检出错：缺少输入'],
    ['抛出空值', 'export const solve = () => { throw null; };', '自检出错：null'],
    ['在回调里抛错', "export const solve = () => new Promise(() => { setTimeout(() => { throw new Error('回调出错'); }); });", '自检出错：回调出错'],
    ['没有返回值', 'export const solve = () => {};', '实际返回 undefined'],
    ['返回数字', 'export const solve = () => 0.05;', '实际返回 0.05'],
    ['返回数组', 'export const solve = () => [0.05];', '实际返回 数组'],
    ['返回空对象', 'export const solve = () => ({});', '返回值里没有指标 clearance'],
    ['返回 NaN', 'export const solve = () => ({ clearance: NaN });', 'clearance 应为有限数值，实际是 NaN'],
    ['其他字段为无穷大', 'export const solve = () => ({ clearance: 0.05, extra: Infinity });', 'extra 应为有限数值，实际是 Infinity'],
    ['数值写成文字', "export const solve = () => ({ clearance: '0.05' });", 'clearance 应为有限数值，实际是 文字 "0.05"'],
    ['返回函数', 'export const solve = () => ({ clearance: () => 0.05 });', 'clearance 应为有限数值，实际是 function 类型的值'],
  ])('求解器%s', async (_name, code, message) => {
    const found = await problems(copy.write(`${DOMAIN}/${solver}`, code).root);
    expect(found).toContain(message);
    expect(found).toMatch(/^solvers {2}solvers\/clearance\.ts /);
  });

  it.each([
    ['导入时死循环', 'for (;;);', '导入超过 1 秒没有完成'],
    ['计算时死循环', 'export const solve = () => { for (;;); };', 'solve 超过 1 秒没有返回'],
    ['Promise 永不完成', 'export const solve = () => new Promise(() => {});', 'solve 超过 1 秒没有返回'],
  ])('求解器%s：到时终止，不留进程', async (_name, code, message) => {
    const pidFile = copy.path('pid');
    copy.write(`${DOMAIN}/${solver}`, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n${code}`);
    const report = await inspectDomain(copy.path(DOMAIN), { solverTimeoutMs: 1000 });
    expect(report.problems.map((p) => p.message).join('\n')).toContain(message);
    expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow('ESRCH');
  }, 20_000);
});

it('按提示的上限填写容差就能通过', async () => {
  const copy = new Copy();
  const change = (tolerance: number) => copy.edit(`${DOMAIN}/solver_manifest.yaml`, (d) => {
    d.solvers[0].self_test = { input: { pin_diameter: 0, hole_diameter: 1.234567 }, expected: { clearance: 1.234567 }, tolerance };
  });
  try {
    const limit = /容差最多 ([\d.]+)/.exec(await problems(change(1).root))?.[1];
    expect(limit).toBe('0.001234567');
    expect(await problems(change(Number(limit)).root)).toBe('');
  } finally {
    copy.dispose();
  }
});

it('空白表单模板可以挂载：字段写了名称，值留空', async () => {
  const copy = new Copy();
  try {
    copy.write(`${DOMAIN}/brief_templates/form.yaml`, 'target_price: null\nmarkets: []\n');
    expect(await problems(copy.root)).toBe('');
  } finally {
    copy.dispose();
  }
});

const check = (root: string) => spawnSync(process.execPath, [join(REPO, 'packages/engine/src/cli.ts'), root], { encoding: 'utf8', timeout: 60_000 });

it('求解器留着定时器，命令也能正常结束', () => {
  const copy = new Copy();
  try {
    copy.write(`${DOMAIN}/solvers/clearance.ts`, 'setInterval(() => {}, 1000);\nexport const solve = () => ({ clearance: 0.05 });');
    expect(check(copy.path('domains'))).toMatchObject({ status: 0, stdout: 'demo-hinge：可以挂载\n' });
  } finally {
    copy.dispose();
  }
}, 60_000);

// 验收时用命令查看的样本，每种问题各一处
it('故意写错的领域包列出全部问题', async () => {
  const report = await inspectDomain(join(REPO, 'tests/fixtures/broken-domains/demo-broken'), { solverTimeoutMs: 1000 });
  expect(report.problems.map((p) => `${p.asset}  ${p.message}`)).toEqual([
    'goal_to_brief_rules.yaml  规则是空的：只有空的列表、对象或空值；请填写推导规则',
    expect.stringMatching(/^brief_templates {2}comment_only\.md 没有实质内容/),
    expect.stringMatching(/^brief_templates {2}empty_fields\.yaml 没有实质内容/),
    'records 与 wiki  records/ 里的文件都没有实质内容：patents/empty.yaml；请至少写入一个文件的内容',
    expect.stringMatching(/^solver_manifest\.yaml {2}求解器 loose_tolerance 的自检容差 0\.1 过宽：指标 clearance /),
    expect.stringMatching(/^solvers {2}solvers\/loop_on_import\.ts 导入超过/),
    expect.stringMatching(/^solvers {2}solvers\/loop_in_solve\.ts solve 超过/),
    expect.stringMatching(/^solvers {2}solvers\/never_resolves\.ts solve 超过/),
    expect.stringMatching(/^solvers {2}solvers\/exits_early\.ts 没有给出结果/),
    expect.stringMatching(/^solvers {2}solvers\/returns_nan\.ts 自检不通过/),
  ]);
}, 30_000);
