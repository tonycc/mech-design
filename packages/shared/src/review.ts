import { z } from 'zod';
import { recordHash, stripBlank } from './hash.ts';
import { KnowledgeRecord } from './knowledge.ts';
import { CONFIRMED_KINDS, type ConfirmedKind, type PatentRecord, type PatentText } from './patent.ts';
import type { ConclusionTask } from './review-state.ts';

export * from './review-state.ts';

/** 全部权利要求原文的校验值，人确认的类型以它为依据 */
export const claimsHash = (claims: PatentText['claims']) => recordHash(claims.map((c) => [c.claim_no, stripBlank(c.text)]));

/** 把人确认的类型叠加到程序解析的结果上。检查、拆解、发布都用叠加后的；.text.json 本身不改 */
export function withConfirmedKinds(record: Pick<PatentRecord, 'confirmed_claim_kinds'>, text: PatentText): PatentText {
  if (!record.confirmed_claim_kinds) return text;
  const confirmed = new Map(record.confirmed_claim_kinds.map((c) => [c.claim_no, c.kind]));
  return { ...text, claims: text.claims.map((c) => ({ ...c, kind: confirmed.get(c.claim_no) ?? c.kind })) };
}

/** 专利页所见内容的校验值。处理时带回来核对，免得按没看过的内容处理；标准用语的变更不算 */
export const patentVersion = (patent: { effectivePublication: string; parseState: string; splitProblem: string | null }, claims: { claimNo: number; kind: string; contentHash: string }[]) =>
  recordHash([patent.effectivePublication, patent.parseState, patent.splitProblem, claims.map((c) => [c.claimNo, c.kind, c.contentHash])]);

const version = z.string('缺少内容校验值，请刷新页面').regex(/^[0-9a-f]{12}$/, '缺少内容校验值，请刷新页面');
export const ReviewVersion = z.strictObject({ version });
export const ConfirmKinds = z.strictObject({
  version,
  kinds: z.array(z.strictObject({ claimNo: z.int('权利要求编号不正确').positive('权利要求编号不正确'), /** to_confirm 是撤销以前的确认 */ kind: z.enum([...CONFIRMED_KINDS, 'to_confirm'], '请选择类型') })).min(1, '请选择类型')
    .refine((list) => new Set(list.map((k) => k.claimNo)).size === list.length, '同一条权利要求只能选一种类型'),
});
export type ConfirmKinds = z.infer<typeof ConfirmKinds>;
export const ChooseSlots = z.strictObject({ slots: z.array(z.string().min(1), '请选择部位').min(1, '请选择部位').max(100, '部位过多') });

/** 取自一国说明书的结论，在同族另一国的说明书里是怎么写的。absent 是那一国没有写到 */
export const OtherVersion = z.strictObject({
  source: z.string().min(1), country: z.string().min(1), language: z.string().min(1), quotes: z.array(z.string().min(1)).min(1).optional(), result: z.enum(['same', 'different', 'absent']), problem: z.string().min(1).optional(),
  /** 那一国说明书的校验值；改以它为准时随引文写进记录 */
  hash: z.string().optional(),
});
export type OtherVersion = z.infer<typeof OtherVersion>;
/** 与原来所引的那一国说法不同的国家，说法相同的合在一起，由大模型照那几国的原文写好 */
export interface Wording { countries: string[]; statement: string; conditions: string; requiredMeasure?: string | undefined }
/** 程序替人先想好的，供待处理页预先填上；没有把握的不给 */
export interface ReviewHints {
  /** 专利编号 → 权利要求号 → 建议的类型 */
  kinds: Record<string, Record<number, ConfirmedKind>>;
  /** 单条结论的编号 → 要做的事，和改好的写法 */
  conclusions: Record<number, { task: ConclusionTask; statement: string; conditions: string; requiredMeasure?: string; unit?: string; /** 改了哪些写法 */ changes: [from: string, to: string][] }>;
}

/** 修改表单能填的字段，换成能通过检查的值 */
const FILLED = { record_id: 'x', statement: 'x', conditions: 'x', sources: ['x'], reviewed_by: null };
const FILLED_FAILURE = { severity: null, required_measure: 'x' };
/** 进入待处理时，已发布的那一条是什么样子。内容校验值不含核对，另外记下 */
const Seen = z.strictObject({
  hash: z.string().min(1),
  review: z.strictObject({ reviewed_by: z.string().nullable(), reviewed_on: z.string().nullable(), reviewed_hash: z.string().nullable(), severity: z.string().nullable() }),
});
export type Seen = z.infer<typeof Seen>;
/**
 * 没有通过检查的单条结论，由处理文档和提炼设计知识的步骤写入。字段与设计知识记录相同，缺什么就不写；
 * 修改表单里填不了的必填项（如失效模式的适用范围）必须带上，否则怎么改都存不了；严重度不收。
 * domain 是所属品类，quote 是所依据的原文，供处理时对照
 */
export const ConclusionDraft = z.strictObject({
  domain: z.string().min(1),
  /** 来源变了、要由人决定怎么改的，是哪条已发布的设计知识；修改时换掉它，不收录时它保持原样 */
  replaces: z.string().min(1).optional(),
  /** 专利提炼得出的：那一条当时的样子。要留住的来源已经写在 record 里 */
  seen: Seen.optional(),
  /** 重新处理文档得出的：那一条当时的样子，和换掉时要给它留住的 */
  base: z.strictObject({
    ...Seen.shape,
    /** 当初拆出的内容里没有、后来由人补充的 */
    added: z.strictObject({ sources: z.array(z.string().min(1)), component_slots: z.array(z.string().min(1)), architectures: z.array(z.string().min(1)), symptom_tags: z.array(z.string().min(1)), sub_architecture: z.string().min(1).optional() }),
    /** 与它有关的全部已发布的，包括 replaces：人处理以后，都算人决定过 */
    related: z.array(z.string().min(1)),
  }).optional(),
  quote: z.strictObject({ text: z.string().min(1), where: z.string().min(1), language: z.string().min(1).optional() }).optional(),
  /** 与同族其他国家的原文不一致的，各国是怎么写的 */
  versions: z.strictObject({ /** 这一条原来引的是哪一件 */ source: z.string().min(1), others: z.array(OtherVersion).min(1) }).optional(),
  record: z.strictObject({
    ...KnowledgeRecord.shape,
    /** 单位可能不在允许的单位表内，所以不限 */
    unit: z.string(), sources: z.array(z.string()), statement: z.string(), conditions: z.string(), credibility: z.string().min(1),
  }).omit({ record_id: true, severity: true, reviewed_by: true, reviewed_on: true, reviewed_hash: true }).partial().required({ kind: true, statement: true, credibility: true }),
}).superRefine(({ record }, ctx) => {
  const { metric: _m, value: _v, unit: _u, source_quotes: _q, source_basis: _b, ...kept } = record;
  const { error } = KnowledgeRecord.safeParse({ ...kept, ...FILLED, ...(record.kind === 'failure_mode' ? FILLED_FAILURE : {}) });
  for (const { message, path } of error?.issues ?? []) ctx.addIssue({ code: 'custom', path: ['record', ...path], message });
});
export type ConclusionDraft = z.infer<typeof ConclusionDraft>;

const statement = z.string('请填写结论').trim().min(1, '请填写结论').max(2000, '结论最多 2000 个字');
const conditions = z.string('请填写适用条件').trim().min(1, '请填写适用条件').max(1000, '适用条件最多 1000 个字');
const sources = z.array(z.string().trim().min(1).max(300)).min(1, '请填写来源').max(50, '来源过多');
const optional = (max: number) => z.string().trim().max(max, `最多 ${max} 个字`).optional().transform((x) => x || undefined);
/** 修改单条结论；其余字段沿用原来的，保存时按设计知识的规则检查 */
export const ConclusionEdit = z.strictObject({
  version,
  statement,
  conditions,
  metric: optional(100),
  value: z.number('数值须为数字').nullable(),
  unit: optional(20),
  sources,
  requiredMeasure: optional(1000),
  /** 与已发布的一条有关、可以换掉它的必须写明：true 是另存为一条，false 是换掉 */
  asNew: z.boolean().optional(),
  /** 没有写明部位的失效模式：选定的部位；空的表示不针对某个部位，按机理收录 */
  slots: z.array(z.string().min(1)).max(100, '部位过多').optional(),
  /** 与已发布的这一条是同一件事，用新的换掉它；hash 是页面上看到的那一条的校验值 */
  into: z.strictObject({ recordId: z.string().min(1), hash: z.string().min(1) }).optional(),
  /** 各国说法不一致，各写一条的其余几条 */
  also: z.array(z.strictObject({ statement, conditions, sources, value: z.number('数值须为数字').nullable(), unit: optional(20), requiredMeasure: optional(1000) })).min(1).max(20, '一次最多写 20 条').optional(),
}).refine((e) => [e.slots, e.into, e.also].filter(Boolean).length <= 1 && (e.asNew === undefined || (!e.into && !e.also)), '一次只能选一种处理方式');
export type ConclusionEdit = z.infer<typeof ConclusionEdit>;
