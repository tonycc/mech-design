import { z } from 'zod';
import { nonEmpty } from './patent.ts';
import { Unit } from './units.ts';

export const KNOWLEDGE_KINDS = ['mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'design_around', 'term'] as const;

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
    sources: z.array(nonEmpty).min(1),
    conditions: nonEmpty,
    credibility: nonEmpty,
    reviewed_by: nonEmpty.nullable(),
  })
  .superRefine((k, ctx) => {
    if (k.value !== undefined && (!k.unit || !k.metric)) {
      ctx.addIssue({ code: 'custom', message: '有数值就必须写明指标和单位' });
    }
    if (k.kind === 'failure_mode' && (!k.applies_to || !k.required_measure || k.severity === undefined)) {
      ctx.addIssue({ code: 'custom', message: '失效模式必须写明适用范围、严重度（未核对写 null）和对应措施' });
    }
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
