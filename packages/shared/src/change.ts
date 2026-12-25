import { z } from 'zod';
import { SEVERITIES, type Severity } from './upload.ts';

/** 先攒着、由平台负责人确认后一起发布的改动：更正设计知识、研发负责人审定、处理候选用语。以后加的种类，在 publish-changes.ts 写明怎样改记录 */
export const CHANGE_KINDS = ['correction', 'approval', 'term'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** 各种改动改成什么。只存操作，发布时在当时的记录上重做 */
export interface ChangePayload {
  /** 只写改动的几栏；hash 是改后整条的校验值，审定和再次更正以它为准；reports 是由此处理的报错 */
  correction: { statement?: string; conditions?: string; hash: string; reports: number[] };
  /** 只有失效模式填严重度 */
  approval: { severity?: Severity };
  /** into 为 null 时转为正式用语；doubts 是处理时看到的复核疑问 */
  term: { into: { id: string; name: string } | null; doubts: string[] };
}
export type ChangeOf<K extends ChangeKind> = {
  [X in K]: {
    id: number;
    kind: X;
    /** 设计知识或用语的编号 */
    target: string;
    title: string;
    payload: ChangePayload[X];
    /** 提出时所依据内容的校验值 */
    baseHash: string;
    by: string;
    on: string;
  };
}[K];
export type RecordChange = ChangeOf<ChangeKind>;

const hash = z.string('请刷新页面后重试').regex(/^[0-9a-f]{12}$/, '请刷新页面后重试');
/** version 是审定人所看内容的校验值 */
export const KnowledgeApproval = z.strictObject({ version: hash, severity: z.enum(SEVERITIES, '请选择严重度').optional() });
export type KnowledgeApproval = z.infer<typeof KnowledgeApproval>;
/** checksum 是页面所见清单的校验值 */
export const PublishInput = z.strictObject({ checksum: hash });
