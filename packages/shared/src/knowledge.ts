import { z } from 'zod';
import { isoDate, nonEmpty } from './patent.ts';
import { TERM_PRESENCE } from './structure.ts';
import { Unit } from './units.ts';

export const KNOWLEDGE_KINDS = ['mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'design_around', 'term', 'structure'] as const;

export const KnowledgeRecord = z
  .strictObject({
    record_id: nonEmpty,
    kind: z.enum(KNOWLEDGE_KINDS),
    statement: nonEmpty,
    literal_check: z.string().optional(),
    sub_architecture: nonEmpty.optional(),
    applies_to: z
      .strictObject({ component_slots: z.array(nonEmpty).min(1), architectures: z.array(nonEmpty).default([]) })
      .optional(),
    metric: nonEmpty.optional(),
    value: z.number().optional(),
    unit: Unit.optional(),
    severity: nonEmpty.nullish(),
    required_measure: nonEmpty.optional(),
    /** 失效模式表现出的故障现象，与专利家族用同一套标签 */
    symptom_tags: z.array(nonEmpty).default([]),
    /** 结构方案：逐个标准用语写明有、没有、是否算有须由代理人判断；没列出的视为未写明 */
    structure_terms: z.record(nonEmpty, z.enum(TERM_PRESENCE)).optional(),
    /** 结构方案：字面差异很小、可能构成等同侵权的原因 */
    equivalence_risk: nonEmpty.optional(),
    /** 结构方案：相关的规避参考、失效模式等 */
    related_records: z.array(nonEmpty).default([]),
    sources: z.array(nonEmpty).min(1),
    conditions: nonEmpty,
    credibility: nonEmpty,
    /** 与 reviewed_on 齐全，且 reviewed_hash（所核对内容的校验值）与现在的内容相符，才算经人核对；设计基线和失效模式的只由研发负责人审定时填写 */
    reviewed_by: nonEmpty.nullable(),
    reviewed_on: isoDate.optional(),
    reviewed_hash: z.string().regex(/^[0-9a-f]{12}$/).optional(),
  })
  .superRefine((k, ctx) => {
    if (k.value !== undefined && (!k.unit || !k.metric)) {
      ctx.addIssue({ code: 'custom', message: '有数值就必须写明指标和单位' });
    }
    if (k.kind === 'failure_mode' && (!k.applies_to || !k.required_measure || k.severity === undefined)) {
      ctx.addIssue({ code: 'custom', message: '失效模式必须写明适用范围、严重度（未核对写 null）和对应措施' });
    }
    if (k.kind === 'structure') {
      if (!k.applies_to || !Object.keys(k.structure_terms ?? {}).length) {
        ctx.addIssue({ code: 'custom', message: '结构方案必须写明所属部位和所含的标准用语' });
      }
      if ([k.literal_check, k.severity, k.required_measure, k.metric, k.value, k.unit].some((v) => v !== undefined)) {
        ctx.addIssue({ code: 'custom', message: '结构方案只写结构本身，不写各国结论、严重度、对应措施和指标' });
      }
    } else if (k.structure_terms || k.equivalence_risk || k.related_records.length) {
      ctx.addIssue({ code: 'custom', message: 'structure_terms、equivalence_risk 和 related_records 只用于结构方案' });
    }
    if (k.kind !== 'failure_mode' && k.symptom_tags.length) ctx.addIssue({ code: 'custom', message: 'symptom_tags 只用于失效模式' });
  });
export type KnowledgeRecord = z.infer<typeof KnowledgeRecord>;

/** 论文、标准、手册等非专利来源。原文不入库，只存出处；知识记录用“编号#章节或页码”引用 */
export const ReferenceRecord = z.strictObject({
  ref_id: z.string().regex(/^[A-Z][A-Z0-9-]*$/, '编号只能用大写字母、数字和连字符'),
  kind: z.enum(['paper', 'standard', 'handbook', 'product_literature']),
  title: nonEmpty,
  author_or_publisher: nonEmpty,
  /** 版次或年份 */
  edition: nonEmpty,
  url: z.url({ protocol: /^https?$/ }).optional(),
});
export type ReferenceRecord = z.infer<typeof ReferenceRecord>;

export const KnowledgeFile = z.strictObject({
  references: z.array(ReferenceRecord).default([]),
  knowledge: z.array(KnowledgeRecord),
});
export type KnowledgeFile = z.infer<typeof KnowledgeFile>;
