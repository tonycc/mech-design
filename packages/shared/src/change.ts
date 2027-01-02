import { z } from 'zod';
import type { Severity } from './upload.ts';

/** 先攒着、由平台负责人确认后一起发布的改动：更正设计知识、登记官方查册、恢复到以前的一版。以后加的种类，在 publish-changes.ts 写明怎样改记录。approval 是以前的审定，term 是以前处理候选用语，term_split 是以前拆开名称，都不再新增；还没有发布的仍可以发布或撤回 */
export const CHANGE_KINDS = ['correction', 'approval', 'term', 'term_split', 'register', 'restore'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** 各种改动改成什么。只存操作，发布时在当时的记录上重做 */
export interface ChangePayload {
  /** 只写改动的几栏；hash 是改后整条的校验值，再次更正以它为准；reports 是由此处理的报错 */
  correction: { statement?: string; conditions?: string; hash: string; reports: number[] };
  /** 只有失效模式填严重度 */
  approval: { severity?: Severity };
  /** into 为 null 时转为正式用语；doubts 是处理时看到的复核疑问 */
  term: { into: { id: string; name: string } | null; doubts: string[] };
  /** 从标准名称下拆开哪几个名称 */
  term_split: { names: string[] };
  /** bases 是登记时各国所依据内容的校验值 */
  register: { docId: string; publication: string; result: RegisterResult; registerName: string; queryRef: string; bases: Record<string, string> };
  /** content 是那一版的内容，存成文字，各栏的先后不变；at 是那一版的时间；text 是专利当时所依据原文的校验值 */
  restore: { record: 'family' | 'patent' | 'knowledge' | 'reference'; historyId: number; at: string; content: string; text: string | null };
}
export const REGISTER_RESULTS = ['失效', '有效'] as const;
export type RegisterResult = (typeof REGISTER_RESULTS)[number];
export type ChangeOf<K extends ChangeKind> = {
  [X in K]: {
    id: number;
    kind: X;
    /** 改的是哪一条：设计知识、用语的编号，或专利和国家；恢复的是记录的编号 */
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
/** checksum 是页面所见清单的校验值 */
export const PublishInput = z.strictObject({ checksum: hash });

const filled = (what: string, max = 200) => z.string(`请填写${what}`).trim().min(1, `请填写${what}`).max(max, `${what}最多 ${max} 个字`);
/** 登记官方查册：查册人和日期取登录的账号和保存当天。publications 是页面上看到的全部公开号 */
export const RegisterCheckInput = z.strictObject({
  countries: z.array(z.string().min(1)).min(1, '请选择国家或地区').transform((list) => [...new Set(list)].sort()),
  result: z.enum(REGISTER_RESULTS, '请选择结果'),
  registerName: filled('登记簿'),
  queryRef: filled('查询编号'),
  publications: z.array(z.string(), '缺少专利的公开号，请刷新页面'),
});
export type RegisterCheckInput = z.infer<typeof RegisterCheckInput>;
