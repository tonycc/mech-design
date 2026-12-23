import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    ['可信等级超出范围', 'solver_manifest.yaml', (d) => { d.solvers[0].tier = 5; }, 'solvers.0.tier'],
  ];
  it.each(cases)('%s', async (_name, file, change, message) => {
    expect(await problems(copy.edit(`${DOMAIN}/${file}`, change).root)).toContain(message);
  });
});
