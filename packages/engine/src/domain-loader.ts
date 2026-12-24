import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describeError, DomainSchema, MetricsFile, RedlinesFile, SolverManifest } from '@mech-design/shared';
import { parse } from 'yaml';
import { emptyFileProblem, hasContent, listFiles } from './content.ts';
import { selfTest, SOLVER_TIMEOUT_MS, toleranceProblems } from './self-test.ts';

export const DOMAIN_ASSETS = [
  'domain_schema.yaml',
  'metrics_and_test_methods.yaml',
  'solver_manifest.yaml',
  'solvers',
  'goal_to_brief_rules.yaml',
  'overlay.md',
  'domain_redlines.yaml',
  'brief_templates',
  'records 与 wiki',
] as const;
export type DomainAsset = (typeof DOMAIN_ASSETS)[number];

export interface DomainProblem {
  asset: DomainAsset;
  message: string;
}
export interface DomainReport {
  domainId: string;
  /** 有任何一条问题就不挂载 */
  mountable: boolean;
  problems: DomainProblem[];
}

interface Contract<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: Parameters<typeof describeError>[0] };
}

/** 启动时检查领域包的 9 项资产。raw/ 只在产品方编译时检查，这里不查 */
export async function inspectDomain(dir: string, { solverTimeoutMs = SOLVER_TIMEOUT_MS } = {}): Promise<DomainReport> {
  const problems: DomainProblem[] = [];
  const report = (asset: DomainAsset, message: string) => problems.push({ asset, message });

  const readYaml = (asset: DomainAsset): unknown => {
    const path = join(dir, asset);
    if (!existsSync(path)) {
      report(asset, '文件缺失');
      return undefined;
    }
    try {
      const value: unknown = parse(readFileSync(path, 'utf8'));
      if (value !== null && value !== undefined) return value;
      report(asset, '文件是空的');
    } catch (e) {
      report(asset, `YAML 格式错误：${(e as Error).message}`);
    }
    return undefined;
  };
  const load = <T>(asset: DomainAsset, contract: Contract<T>): T | undefined => {
    const value = readYaml(asset);
    if (value === undefined) return undefined;
    const result = contract.safeParse(value);
    if (result.success) return result.data;
    for (const message of describeError(result.error)) report(asset, message);
    return undefined;
  };
  const checkRefs = (asset: DomainAsset, where: string, refs: readonly string[], known: ReadonlySet<string>, what: string) => {
    for (const ref of refs) if (!known.has(ref)) report(asset, `${where} 引用了不存在的${what} ${ref}`);
  };
  const ids = (asset: DomainAsset, what: string, items: readonly { id: string }[]): Set<string> => {
    const seen = new Set<string>();
    for (const { id } of items) {
      if (seen.has(id)) report(asset, `${what}编号 ${id} 重复`);
      seen.add(id);
    }
    return seen;
  };

  /** 只要求有一个文件有内容，各文件是否合格由各自的检查负责 */
  const checkFolder = (asset: DomainAsset, folder: string, prefix = '') => {
    const files = listFiles(join(dir, folder));
    if (!files.length) report(asset, `${prefix}缺失或为空`);
    else if (files.every((f) => emptyFileProblem(join(dir, folder, f)))) report(asset, `${prefix}里的文件都没有实质内容：${files.join('、')}；请至少写入一个文件的内容`);
  };

  const schema = load('domain_schema.yaml', DomainSchema);
  const metrics = load('metrics_and_test_methods.yaml', MetricsFile);
  const manifest = load('solver_manifest.yaml', SolverManifest);
  checkFolder('solvers', 'solvers', '目录');
  const rules = readYaml('goal_to_brief_rules.yaml');
  if (rules !== undefined && !hasContent(rules)) report('goal_to_brief_rules.yaml', '规则是空的：只有空的列表、对象或空值；请填写推导规则');
  const overlay = join(dir, 'overlay.md');
  const overlayProblem = existsSync(overlay) ? emptyFileProblem(overlay) : undefined;
  if (!existsSync(overlay)) report('overlay.md', '文件缺失或为空');
  else if (overlayProblem) report('overlay.md', `${overlayProblem}；请写入设计规范`);
  const redlines = load('domain_redlines.yaml', RedlinesFile);
  const templates = listFiles(join(dir, 'brief_templates'));
  if (!templates.length) report('brief_templates', '目录缺失或为空');
  for (const file of templates) {
    const problem = emptyFileProblem(join(dir, 'brief_templates', file));
    if (problem) report('brief_templates', `${file} ${problem}；请写入模板内容，或删除这个文件`);
  }
  for (const part of ['records', 'wiki']) checkFolder('records 与 wiki', part, `${part}/ `);

  const metricIds = metrics && ids('metrics_and_test_methods.yaml', '指标', metrics.metrics);
  const redlineIds = redlines && ids('domain_redlines.yaml', '红线', redlines.redlines);
  const archIds = schema && ids('domain_schema.yaml', '子构型', schema.sub_architectures);

  if (schema && archIds) {
    const asset = 'domain_schema.yaml';
    const parameters = ids(asset, '参数', schema.parameters);
    const chains = ids(asset, '尺寸链', schema.dimension_chains);
    const slots = ids(asset, '功能部位', schema.component_slots);
    ids(asset, '结构选项', schema.structure_options);
    ids(asset, '标准用语', schema.structure_terms);
    ids(asset, '故障现象', schema.symptom_tags);
    for (const c of schema.dimension_chains) checkRefs(asset, `尺寸链 ${c.id}`, c.parameters, parameters, '参数');
    for (const o of schema.structure_options) {
      checkRefs(asset, `结构选项 ${o.id}`, o.sub_architectures, archIds, '子构型');
      checkRefs(asset, `结构选项 ${o.id}`, o.component_slots, slots, '功能部位');
      checkRefs(asset, `结构选项 ${o.id}`, o.dimension_chains, chains, '尺寸链');
    }
    for (const m of metrics?.metrics ?? []) {
      checkRefs('metrics_and_test_methods.yaml', `指标 ${m.id}`, m.key_parameters, parameters, '参数');
      checkRefs('metrics_and_test_methods.yaml', `指标 ${m.id}`, m.tolerance_chains, chains, '尺寸链');
    }
  }
  if (redlineIds) {
    for (const m of metrics?.metrics ?? []) {
      checkRefs('metrics_and_test_methods.yaml', `指标 ${m.id}`, m.redlines, redlineIds, '红线');
    }
  }
  if (manifest) {
    const asset = 'solver_manifest.yaml';
    ids(asset, '求解器', manifest.solvers);
    for (const s of manifest.solvers) {
      if (archIds) checkRefs(asset, `求解器 ${s.id}`, s.sub_architectures, archIds, '子构型');
      if (metricIds) checkRefs(asset, `求解器 ${s.id}`, s.metrics, metricIds, '指标');
      for (const m of s.metrics) if (!(m in s.self_test.expected)) report(asset, `求解器 ${s.id} 的自检用例没有核对指标 ${m}`);
      for (const problem of toleranceProblems(s.self_test)) report(asset, `求解器 ${s.id} 的${problem}`);
      const failure = await selfTest(join(dir, s.entry), s.self_test, solverTimeoutMs);
      if (failure) report('solvers', `${s.entry} ${failure}`);
    }
  }
  return { domainId: basename(dir), mountable: problems.length === 0, problems };
}
