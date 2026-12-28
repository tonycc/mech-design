// 修改历史页和记录文件页用到的内容

import { z } from 'zod';
import type { RecordName } from './labels.ts';

/** 改前或改后没有这一项的为 null */
export interface Difference { label: string; before: string | null; after: string | null }

export interface HistoryEntry {
  id: number;
  at: string;
  kind: RecordName;
  recordId: string;
  title: string;
  action: string;
  /** 操作人；程序做的为空 */
  by: string | null;
  jobId: number | null;
  /** 任务记录会清理，清理后没有页面可看 */
  jobExists: boolean;
  version: number | null;
}
/** 列表只写改了哪几项 */
export type HistoryRow = HistoryEntry & { changed: string };
export interface HistoryList {
  rows: HistoryRow[];
  /** 还有更早的 */
  more: boolean;
}
export interface RecordVersion extends HistoryEntry {
  differences: Difference[];
  /** now 是现在的内容；pending 已列入“发布更新”；不能恢复的为 null，reason 写明原因 */
  state: 'now' | 'pending' | 'restorable' | null;
  reason: string | null;
  /** 恢复后与现在相比会怎样变 */
  preview: Difference[];
}
export interface RecordHistory {
  kind: RecordName;
  recordId: string;
  title: string;
  /** 现在内容的校验值，恢复时带回来 */
  basis: string;
  versions: RecordVersion[];
}

export const HISTORY_WHO = ['person', 'program'] as const;
export const HistoryQuery = z.object({
  q: z.string().trim().max(200, '最多输入 200 个字').default(''),
  who: z.enum(HISTORY_WHO, '筛选条件不正确').optional(),
  before: z.coerce.number('编号不正确').int('编号不正确').min(1, '编号不正确').optional(),
});
export type HistoryQuery = z.infer<typeof HistoryQuery>;
const hash = z.string('请刷新页面后重试').regex(/^[0-9a-f]{12}$/, '请刷新页面后重试');
export const RestoreInput = z.strictObject({ basis: hash });

/** 记录文件最大多少，按压缩后算 */
export const TRANSFER_MAX_MB = 100;
const archive = z.base64('文件内容不完整，请重新选择文件').min(1, '请选择文件');
export const CompareInput = z.strictObject({ data: archive });
export const IMPORT_CHOICES = ['library', 'file'] as const;
export type ImportChoice = (typeof IMPORT_CHOICES)[number];
/** checksum 是页面所见比较结果的校验值；choices 写明每条冲突以哪个为准 */
export const ImportInput = z.strictObject({ data: archive, checksum: hash, choices: z.record(z.string(), z.enum(IMPORT_CHOICES, '请选择以哪个为准')) });
export type ImportInput = z.infer<typeof ImportInput>;

/** 专利和它的原文合成一条 */
export interface ComparedRecord { key: string; kind: RecordName; recordId: string; title: string; differences: Difference[] }
export type Compared =
  | { errors: { where: string; message: string }[] }
  | {
      errors: null;
      added: ComparedRecord[];
      updated: ComparedRecord[];
      conflicts: ComparedRecord[];
      /** 文件没有变，知识库里改过的，保留 */
      newer: number;
      same: number;
      /** 只在知识库里的，不删除 */
      missing: number;
      checksum: string;
    };
export interface ExportState { exportedAt: string | null; exportedBy: string | null }
