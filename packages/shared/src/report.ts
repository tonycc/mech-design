import { z } from 'zod';

/** 能报告错误的内容；结构方案与设计知识同在一张表，处理方式不同，所以分开 */
export const REPORT_TARGETS = ['patent', 'knowledge', 'structure'] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];

/** 待处理、已更正待发布、已更正、已转去修改记录、不是错误 */
export const REPORT_STATUSES = ['open', 'corrected_pending', 'corrected', 'transferred', 'rejected'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** 只收编号和问题描述，其余由服务端填写 */
export const ReportCreate = z.strictObject({
  targetId: z.string('请指明内容编号').trim().min(1, '请指明内容编号').max(200, '内容编号不正确'),
  description: z.string('请写明哪里不对').trim().min(1, '请写明哪里不对').max(1000, '最多写 1000 个字'),
});
export type ReportCreate = z.infer<typeof ReportCreate>;

const note = z.string('请填写回复').trim().min(1, '请填写回复').max(1000, '回复最多 1000 个字');

export const ReportReply = z.strictObject({ result: z.enum(['transferred', 'rejected'], '请选择结果'), note, again: z.literal(true).optional() })
  .refine((r) => !r.again || r.result === 'rejected', '已转去修改记录的，只能改成不是错误');
export type ReportReply = z.infer<typeof ReportReply>;

export const KnowledgeCorrection = z.strictObject({
  statement: z.string('请填写结论').trim().min(1, '请填写结论').max(2000, '结论最多 2000 个字'),
  conditions: z.string('请填写适用条件').trim().min(1, '请填写适用条件').max(2000, '适用条件最多 2000 个字'),
  note,
  /** 打开时那条知识的校验值；保存时已经不同的，不覆盖别人的改动 */
  contentHash: z.string('请刷新页面后重试').min(1, '请刷新页面后重试'),
});
export type KnowledgeCorrection = z.infer<typeof KnowledgeCorrection>;

export const KnowledgeState = z.strictObject({ enabled: z.boolean('请选择停用或恢复') });
