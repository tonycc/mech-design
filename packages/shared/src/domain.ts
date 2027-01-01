import { z } from 'zod';
import { nonEmpty } from './patent.ts';
import { Unit } from './units.ts';

const id = z.string().regex(/^[a-z][a-z0-9_]*$/, '编号只能用小写字母、数字和下划线');
const redlineId = z.string().regex(/^RL-[A-Z0-9]+-\d+$/, '红线编号格式应为 RL-类别-序号');

export const TERM_KINDS = ['零件', '连接', '位置', '尺寸关系', '形状', '材料', '功能'] as const;
/** 只写“金属”看不出说的是哪个零件，比对时会对到别的零件上 */
export const MATERIAL_RULE = '写明用什么材料制成的，另用一条材料用语，name 写清楚是哪个零件，如“甲为金属制”，不能只写“金属”；新增的零件用语名称里不写材料；用了现有的零件用语、名称已经写明材料的（如“金属制的甲”），不用再写材料用语';
export const StructureTerm = z.strictObject({
  id,
  kind: z.enum(TERM_KINDS),
  name: nonEmpty,
  /** 表格里用的简称，没有就用 name */
  short_name: nonEmpty.optional(),
  /** 只放含义和范围都相同的叫法 */
  synonyms: z.array(nonEmpty).default([]),
  /** 该用语包含的具体零件，范围比用语本身小 */
  includes: z.array(nonEmpty).default([]),
  key: z.boolean(),
  /** 拆解时由模型取的名称，没有人确认过，比对只得出“看具体结构”。页面上不标；结构方案选用它就算确认，见 wiki-compiler 的 merged-library.ts */
  candidate: z.literal(true).optional(),
  /** 与哪条用语是同一个零件，写那一条的编号；那一条的名称是标准名称，这一条是其他名称。由程序归并，见 same-term.ts */
  same_as: id.optional(),
  /** 人拆开过的名称，以后不再自动归并。两边都写 */
  apart: z.array(nonEmpty).min(1).optional(),
}).superRefine((t, ctx) => {
  if (t.candidate && t.includes.length) ctx.addIssue({ code: 'custom', path: ['includes'], message: '模型取的名称不写所含零件，确认以后再写' });
  if (t.same_as && (t.kind !== '零件' || !t.candidate)) ctx.addIssue({ code: 'custom', path: ['same_as'], message: '只有模型取的零件名称才归并到别的用语' });
});
export type StructureTerm = z.infer<typeof StructureTerm>;
/** 页面上显示的名称 */
export const termLabel = (t: StructureTerm, short = false) => (short && t.short_name) || t.name;

/** 从标准名称下拆开几个名称 */
export const TermSplit = z.strictObject({ names: z.array(nonEmpty, '请选择名称').min(1, '请选择名称').transform((list) => [...new Set(list)]) });
export type TermSplit = z.infer<typeof TermSplit>;
export const StructureTermsFile = z.strictObject({ structure_terms: z.array(StructureTerm) });

export const ComponentSlot = z.strictObject({ id, name: nonEmpty });
export type ComponentSlot = z.infer<typeof ComponentSlot>;

export const SymptomTag = z.strictObject({ id, name: nonEmpty });
export type SymptomTag = z.infer<typeof SymptomTag>;

/** 知识库只需要这几项，领域包其余内容未齐时也能先入库专利 */
export const DomainVocabulary = z.looseObject({
  name: nonEmpty,
  component_slots: z.array(ComponentSlot).min(1),
  structure_terms: z.array(StructureTerm),
  sub_architectures: z.array(z.looseObject({ id })).optional(),
  symptom_tags: z.array(SymptomTag).default([]),
});
export type DomainVocabulary = z.infer<typeof DomainVocabulary>;

const Parameter = z
  .strictObject({
    id,
    name: nonEmpty,
    type: z.enum(['number', 'integer', 'string', 'boolean']),
    unit: Unit.optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    options: z.array(nonEmpty).optional(),
  })
  .refine((p) => (p.type !== 'number' && p.type !== 'integer') || p.unit !== undefined, '数值参数必须写单位，无量纲写 "1"');

export const DomainSchema = z.strictObject({
  name: nonEmpty,
  sub_architectures: z.array(z.strictObject({ id, name: nonEmpty })).min(1),
  component_slots: z.array(ComponentSlot).min(1),
  parameters: z.array(Parameter).min(1),
  dimension_chains: z.array(z.strictObject({ id, name: nonEmpty, parameters: z.array(id).min(2) })),
  structure_options: z
    .array(
      z.strictObject({
        id,
        name: nonEmpty,
        sub_architectures: z.array(id).min(1),
        component_slots: z.array(id).min(1),
        dimension_chains: z.array(id).default([]),
      }),
    )
    .min(1),
  load_spectrum: z.array(Parameter).min(1),
  structure_terms: z.array(StructureTerm).min(1),
  symptom_tags: z.array(SymptomTag).default([]),
});
export type DomainSchema = z.infer<typeof DomainSchema>;

export const MetricsFile = z.strictObject({
  metrics: z
    .array(
      z.strictObject({
        id,
        name: nonEmpty,
        unit: Unit,
        direction: z.enum(['higher_is_better', 'lower_is_better', 'on_target']),
        min_credibility_tier: z.int().min(1).max(4),
        key_parameters: z.array(id).min(1),
        tolerance_chains: z.array(id).default([]),
        redlines: z.array(redlineId).default([]),
        test_method: nonEmpty,
        acceptance: nonEmpty,
      }),
    )
    .min(1),
});
export type MetricsFile = z.infer<typeof MetricsFile>;

export const SolverManifest = z.strictObject({
  solvers: z
    .array(
      z.strictObject({
        id,
        name: nonEmpty,
        tier: z.int().min(1).max(4),
        entry: z.string().regex(/^solvers\/[\w-]+\.ts$/, '应指向 solvers/ 下的 .ts 文件'),
        sub_architectures: z.array(id).min(1),
        metrics: z.array(id).min(1),
        self_test: z.strictObject({
          input: z.record(z.string(), z.unknown()),
          expected: z.record(id, z.number('期望值应为有限数值')),
          tolerance: z.number('容差应为大于 0 的有限数值').positive('容差应为大于 0 的有限数值'),
        }),
      }),
    )
    .min(1),
});
export type SolverManifest = z.infer<typeof SolverManifest>;

/** 产品只带空白模板，真实值存在客户系统，所以 value 只能是 null */
export const RedlinesFile = z.strictObject({
  redlines: z
    .array(
      z.strictObject({
        id: redlineId,
        name: nonEmpty,
        unit: Unit.nullable(),
        severity: z.enum(['HARD_STOP', 'COST_GATE', 'ADVISORY']),
        value: z.null('产品自带的模板不能填值'),
      }),
    )
    .min(1),
});
export type RedlinesFile = z.infer<typeof RedlinesFile>;

/** 求解器入口文件须导出的函数：输入参数，返回“指标编号 → 数值” */
export type Solve = (input: Record<string, unknown>) => Record<string, number> | Promise<Record<string, number>>;
