import { z } from 'zod';
import { Jurisdiction } from './countries.ts';
import { COVERAGE_VALID_DAYS, type CoverageRecord, OFFICIAL_CHECK_RESULTS } from './patent.ts';
import { SEVERITIES, type Severity } from './upload.ts';

/** 先攒着、由平台负责人确认后一起发布的改动：更正设计知识、研发负责人审定、处理候选用语、登记采集记录、登记官方查册、恢复到以前的一版。以后加的种类，在 publish-changes.ts 写明怎样改记录 */
export const CHANGE_KINDS = ['correction', 'approval', 'term', 'coverage', 'register', 'restore'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** 各种改动改成什么。只存操作，发布时在当时的记录上重做 */
export interface ChangePayload {
  /** 只写改动的几栏；hash 是改后整条的校验值，审定和再次更正以它为准；reports 是由此处理的报错 */
  correction: { statement?: string; conditions?: string; hash: string; reports: number[] };
  /** 只有失效模式填严重度 */
  approval: { severity?: Severity };
  /** into 为 null 时转为正式用语；doubts 是处理时看到的复核疑问 */
  term: { into: { id: string; name: string } | null; doubts: string[] };
  /** 一个国家的一个部位；没有与官方库核对的 result 为 null */
  coverage: { domain: string; country: string; slot: string; query: string; dataSource: string; result: (typeof OFFICIAL_CHECK_RESULTS)[number] | null; note: string | null };
  /** bases 是登记时各国所依据内容的校验值 */
  register: { docId: string; publication: string; result: RegisterResult; registerName: string; queryRef: string; bases: Record<string, string> };
  /** content 是那一版的内容，存成文字，各栏的先后不变；at 是那一版的时间；text 是专利当时所依据原文的校验值 */
  restore: { record: 'family' | 'patent' | 'knowledge' | 'reference' | 'coverage'; domainId: string; historyId: number; at: string; content: string; text: string | null };
}
export const REGISTER_RESULTS = ['失效', '有效'] as const;
export type RegisterResult = (typeof REGISTER_RESULTS)[number];
export type ChangeOf<K extends ChangeKind> = {
  [X in K]: {
    id: number;
    kind: X;
    /** 改的是哪一条：设计知识、用语的编号，或品类、部位、专利和国家；恢复的是记录的编号 */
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

const filled = (what: string, max = 200) => z.string(`请填写${what}`).trim().min(1, `请填写${what}`).max(max, `${what}最多 ${max} 个字`);
/** 登记采集记录：检索日期取保存当天，核对人取登录的账号 */
export const CoverageInput = z.strictObject({
  domain: z.string('请选择部位').min(1, '请选择部位'),
  slot: z.string('请选择部位').min(1, '请选择部位'),
  country: z.string('请选择地区').min(1, '请选择地区').pipe(Jurisdiction),
  query: filled('检索式', 5000),
  dataSource: filled('数据源'),
  result: z.enum(OFFICIAL_CHECK_RESULTS, '请选择与官方库核对的结果').nullable(),
  note: z.string('差异须为文字').trim().max(1000, '差异最多 1000 个字').nullish().transform((s) => s || null),
}).superRefine((c, ctx) => {
  if (c.result === '不一致' && !c.note) ctx.addIssue({ code: 'custom', path: ['note'], message: '请写明差异' });
}).transform((c) => ({ ...c, note: c.result === '不一致' ? c.note : null }));
export type CoverageInput = z.infer<typeof CoverageInput>;

/** 登记官方查册：查册人和日期取登录的账号和保存当天。publications 是页面上看到的全部公开号 */
export const RegisterCheckInput = z.strictObject({
  countries: z.array(z.string().min(1)).min(1, '请选择国家或地区').transform((list) => [...new Set(list)].sort()),
  result: z.enum(REGISTER_RESULTS, '请选择结果'),
  registerName: filled('登记簿'),
  queryRef: filled('查询编号'),
  publications: z.array(z.string(), '缺少专利的公开号，请刷新页面'),
});
export type RegisterCheckInput = z.infer<typeof RegisterCheckInput>;

/** 登记的采集记录写成什么 */
export function coverageOf({ payload: p, by, on }: Pick<ChangeOf<'coverage'>, 'payload' | 'by' | 'on'>): CoverageRecord {
  const until = new Date(Date.parse(on) + COVERAGE_VALID_DAYS * 86_400_000).toISOString().slice(0, 10);
  return {
    country: p.country, component_slot: p.slot, query: p.query, data_source: p.dataSource, searched_on: on,
    official_check_result: p.result, ...(p.note ? { official_check_note: p.note } : {}), checked_by: p.result ? by : null, valid_until: until,
  };
}
