import { z } from 'zod';
import { Unit } from './units.ts';

const text = z.string().trim();

export const UPLOAD_KINDS = ['paper', 'standard', 'handbook', 'product_literature', 'patent'] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];
export const UPLOAD_KIND_NAME: Record<UploadKind, string> = {
  paper: '论文',
  standard: '标准',
  handbook: '手册',
  product_literature: '厂商资料',
  patent: '专利原件',
};

/** 由任务拆成单条结论的；厂商资料只保存 */
export const DOCUMENT_KINDS = ['paper', 'standard', 'handbook'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const isDocumentKind = (kind: UploadKind): kind is DocumentKind => (DOCUMENT_KINDS as readonly string[]).includes(kind);
/** 上传文件里的一页（HTML、TXT 为一段）：to_extract 还没有读；ready 有可用的文字；to_scan 等待识别；unclear 识别不清，不从中提炼；blank 空白页；failed 始终处理不了，跳过，可以再试 */
export const PAGE_STATES = ['to_extract', 'ready', 'to_scan', 'unclear', 'blank', 'failed'] as const;
export type PageState = (typeof PAGE_STATES)[number];

/** 已经处理过的文件再处理哪些：没有处理的页；识别不清的页；全部，即识别不清和没有处理的页再试，并整份重新拆解。还没有处理完的接着做，不看这一项 */
export const UploadProcess = z.strictObject({ redo: z.enum(['failed', 'unclear', 'all']).default('failed') });
export type UploadProcess = z.infer<typeof UploadProcess>;

/** 连着三个以上的写成“2–5” */
export function pageRanges(list: number[]): string {
  const runs: number[][] = [];
  for (const no of [...list].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && run.at(-1) === no - 1) run.push(no);
    else runs.push([no]);
  }
  return runs.map((r) => (r.length > 2 ? `${r[0]}–${r.at(-1)}` : r.join('、'))).join('、');
}

export const UPLOAD_FORMATS = ['pdf', 'html', 'txt'] as const;
export type UploadFormat = (typeof UPLOAD_FORMATS)[number];
export const UPLOAD_MAX_BYTES = 30 * 1024 * 1024;

export const MANUAL_KNOWLEDGE_KINDS = ['mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'design_around', 'term'] as const;
export type ManualKnowledgeKind = (typeof MANUAL_KNOWLEDGE_KINDS)[number];

export const SEVERITIES = ['高', '中', '低'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** 根据扩展名判断文件格式，不支持的返回 null */
export function formatFromName(fileName: string): UploadFormat | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

/** 整理输入的公开号：去掉空格、逗号、横线和斜线。不像公开号的返回 undefined */
export function cleanPatentNumber(input: string): string | undefined {
  const value = input.normalize('NFKC').toUpperCase().replace(/[\s,/\-]+/g, '');
  return /^[A-Z]{2}[A-Z]{0,2}\d{4,}(?:[A-Z]\d?)?$/.test(value) ? value : undefined;
}

/** 解析专利号清单（支持换行、逗号、分号、制表符、空格分隔），去重并列出无法识别的项 */
export function parsePatentList(input: string): { numbers: string[]; invalid: string[] } {
  const tokens = input
    .replace(/^\uFEFF/, '')
    .split(/[\r\n,，;；\t\s]+/)
    .map((s) => s.replace(/^["']+|["']+$/g, '').trim())
    .filter(Boolean);
  const numbers: string[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];
  for (const raw of tokens) {
    const cleaned = cleanPatentNumber(raw);
    if (!cleaned) {
      invalid.push(raw);
      continue;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      numbers.push(cleaned);
    }
  }
  return { numbers, invalid };
}

export const UploadCreate = z
  .strictObject({
    domain: text.min(1, '请选择品类'),
    kind: z.enum(UPLOAD_KINDS, '请选择类型'),
    fileName: text.optional(),
    contentBase64: z.string().optional(),
    publication: text.optional(),
    title: text.optional(),
    authorOrPublisher: text.optional(),
    edition: text.optional(),
    url: text.optional(),
    slots: z.array(text.min(1)).default([]),
  })
  .superRefine((u, ctx) => {
    const hasFile = Boolean(u.fileName || u.contentBase64);
    const linkOnly = u.kind === 'product_literature' && !hasFile && Boolean(u.url);
    if (!linkOnly) {
      if (!u.fileName) {
        ctx.addIssue({
          code: 'custom',
          path: ['fileName'],
          message: u.kind === 'product_literature' ? '请选择要上传的文件，或填写来源链接' : '请选择要上传的文件',
        });
      } else if (!formatFromName(u.fileName)) {
        ctx.addIssue({ code: 'custom', path: ['fileName'], message: '不支持这种文件格式，只支持 PDF、HTML 和 TXT' });
      }
      if (!u.contentBase64) ctx.addIssue({ code: 'custom', path: ['fileName'], message: '文件内容为空' });
    }
    if (u.url && !z.url({ protocol: /^https?$/ }).safeParse(u.url).success) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: '来源链接须以 http:// 或 https:// 开头' });
    }
    if (u.kind === 'patent') {
      if (!u.publication) ctx.addIssue({ code: 'custom', path: ['publication'], message: '请填写专利号' });
      if (u.domain === 'common') ctx.addIssue({ code: 'custom', path: ['domain'], message: '专利原件请选择具体品类' });
    } else {
      if (!u.title) ctx.addIssue({ code: 'custom', path: ['title'], message: '请填写标题' });
      if (!u.authorOrPublisher) ctx.addIssue({ code: 'custom', path: ['authorOrPublisher'], message: '请填写作者或出版方' });
      if (!u.edition) ctx.addIssue({ code: 'custom', path: ['edition'], message: '请填写版次或年份' });
    }
  });
export type UploadCreate = z.infer<typeof UploadCreate>;

export const PatentListImport = z.strictObject({
  domain: text.min(1, '请选择品类').refine((d) => d !== 'common', '专利号清单请选择具体品类'),
  numbers: text.min(1, '请输入专利号'),
  query: text.min(1, '请填写清单来自哪个检索'),
  slots: z.array(text.min(1)).default([]),
});
export type PatentListImport = z.infer<typeof PatentListImport>;

export const ManualKnowledgeCreate = z
  .strictObject({
    domain: text.min(1, '请选择品类'),
    kind: z.enum(MANUAL_KNOWLEDGE_KINDS, '请选择类型'),
    slot: text.optional(),
    statement: text.min(1, '请填写结论'),
    conditions: text.min(1, '请填写适用条件'),
    requiredMeasure: text.optional(),
    severity: z.enum(SEVERITIES, '严重度只能选高、中、低').nullable().optional(),
    value: z.number('数值须为数字').finite('数值须为有效数字').nullable().optional(),
    unit: text.optional(),
    metric: text.optional(),
    sourceRef: text.min(1, '请填写来源编号'),
    sourceAnchor: text.optional(),
  })
  .superRefine((m, ctx) => {
    if (m.kind === 'failure_mode') {
      if (m.domain === 'common') ctx.addIssue({ code: 'custom', path: ['domain'], message: '失效模式请选择具体品类' });
      if (!m.slot) ctx.addIssue({ code: 'custom', path: ['slot'], message: '失效模式必须选择部位' });
      if (!m.requiredMeasure) ctx.addIssue({ code: 'custom', path: ['requiredMeasure'], message: '失效模式必须填写对应措施' });
    } else {
      if (m.requiredMeasure) ctx.addIssue({ code: 'custom', path: ['requiredMeasure'], message: '只有失效模式填写对应措施' });
      if (m.severity) ctx.addIssue({ code: 'custom', path: ['severity'], message: '只有失效模式填写严重度' });
    }
    const hasValue = m.value !== undefined && m.value !== null;
    if (hasValue) {
      if (!m.metric) ctx.addIssue({ code: 'custom', path: ['metric'], message: '有数值就必须写明指标' });
      if (!m.unit) ctx.addIssue({ code: 'custom', path: ['unit'], message: '有数值就必须选择单位' });
      else if (!Unit.safeParse(m.unit).success) ctx.addIssue({ code: 'custom', path: ['unit'], message: `单位 ${JSON.stringify(m.unit)} 不在允许的单位表内` });
    } else if (m.unit || m.metric) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: '填写了指标或单位时，请填写数值' });
    }
    if (m.sourceRef.includes('#')) ctx.addIssue({ code: 'custom', path: ['sourceRef'], message: '来源编号不要带 #，权利要求号或页码请填在右侧' });
    if (m.sourceAnchor?.includes('#')) ctx.addIssue({ code: 'custom', path: ['sourceAnchor'], message: '位置不能包含 #' });
  });
export type ManualKnowledgeCreate = z.infer<typeof ManualKnowledgeCreate>;
