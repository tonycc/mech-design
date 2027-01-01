import { z } from 'zod';

/** fetch 手动抓取；upload 上传专利原件；document 处理上传的论文、标准和手册；retry 自动重试没取全的；status 复查法律状态；members 查找家族新成员；split 重新拆解一件；label 品类增加部位后补标以前入库的家族；knowledge 从一个家族提炼设计知识；pdf 补抓已入库专利的 PDF；merge 归并一个品类的零件名称 */
export const JOB_KINDS = ['fetch', 'upload', 'document', 'retry', 'status', 'members', 'split', 'label', 'knowledge', 'pdf', 'merge'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
/** 每个任务只归一页：抓取专利的在“专利抓取”，上传的在“文件上传”，补标部位、重新拆解和归并零件名称在“待处理” */
export const JOB_PAGES = ['fetch', 'upload', 'review'] as const;
export type JobPage = (typeof JOB_PAGES)[number];
export const JOB_PAGE: Record<JobKind, JobPage> = { fetch: 'fetch', retry: 'fetch', status: 'fetch', members: 'fetch', knowledge: 'fetch', pdf: 'fetch', upload: 'upload', document: 'upload', split: 'review', label: 'review', merge: 'review' };
/** needs_slots 没有写入：没有指明品类，或整个家族标不出部位；closed 不再处理 */
export const JOB_STATES = ['queued', 'running', 'done', 'needs_slots', 'failed', 'closed'] as const;
export type JobState = (typeof JOB_STATES)[number];
export const JOB_STEPS = ['check', 'fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare', 'merge'] as const;
export type JobStep = (typeof JOB_STEPS)[number];
/** 页面上的步骤。抓取或上传完接着做的提炼在后台是另一个任务，页面上算作最后一步 */
export type ShownStep = JobStep | 'distil';
export const LOG_LEVELS = ['ok', 'warn', 'bad'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const JOB_STEP_NAME: Record<ShownStep, string> = {
  check: '复查法律状态', fetch: '抓取与解析', place: '标注部位', publish: '发布', pdf: '另存 PDF', split: '拆解与复核', publish_split: '发布拆解结果',
  extract: '提取文字', scan: '识别扫描件', conclusions: '拆成单条结论', review: '复核设计知识', terms: '对应标准用语',
  knowledge: '从说明书提炼', compare: '比对各国技术特征', distil: '提炼设计知识', merge: '归并零件名称',
};
/** 各类任务依次经过的步骤；抓取和上传的，新家族没有指明部位才有“标注部位” */
export const STEPS_OF: Record<JobKind, ShownStep[]> = {
  fetch: ['fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'distil'],
  upload: ['fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'distil'],
  document: ['extract', 'scan', 'conclusions', 'review', 'terms', 'publish'],
  retry: ['fetch', 'publish', 'pdf', 'split', 'publish_split'],
  members: ['fetch', 'publish', 'pdf', 'split', 'publish_split'],
  status: ['check'],
  split: ['split', 'publish_split'],
  label: ['place', 'publish'],
  knowledge: ['knowledge', 'compare', 'review', 'publish'],
  pdf: ['pdf'],
  merge: ['merge', 'publish'],
};

/** 任务为什么、由谁、在哪里发起。by 是账号的姓名，系统自己发起的没有；via 是页面名称，或“系统自动”等，几个页面都能发起的不写 */
export interface JobOrigin { reason: string; by?: string | undefined; via?: string | undefined }
export const AUTO = '系统自动';
export const COMMAND = '命令行';
export const originText = ({ by, via }: JobOrigin) => (!by ? via ?? '' : via ? `${by}在“${via}”中发起` : `${by}发起`);

/** 抓取时每一件的结果，写在“抓取与解析”的记录里 */
export const FETCH_RESULT = { complete: '已取到', no_description: '说明书不全', failed: '解析失败', not_fetched: '未取到原文' } as const;

/** 专利列表的筛选；busy 是排队中和运行中，textless 是做完了却没有取到正文 */
export const PATENT_JOB_STATES = ['busy', 'failed', 'needs_slots', 'textless', 'done', 'closed'] as const;
export type PatentJobState = (typeof PATENT_JOB_STATES)[number];

export const SCHEDULE_KINDS = ['status', 'members'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];
export const SCHEDULE_NAME: Record<ScheduleKind, string> = { status: '复查法律状态', members: '查找家族新成员' };

export const ScheduleUpdate = z.strictObject({
  revision: z.int('版本不正确').min(1, '版本不正确').max(2_147_483_647, '版本不正确'),
  settings: z.strictObject({
    days: z.int('间隔须为整数').min(1, '间隔至少 1 天').max(365, '间隔最多 365 天'),
    enabled: z.boolean('没有选择状态'),
  }),
});
export type ScheduleUpdate = z.infer<typeof ScheduleUpdate>;

/** 采集记录到期前多少天提醒重新检索 */
export const COVERAGE_NOTICE_DAYS = 14;

/** 后台除了运行任务还要做的：登记抓取期间上传的出处，把没取全的、还没有 PDF 的、来源变了要重新提炼的、有新零件名称要归并的和定期任务排上队，核对查询用的表与记录是否一致；每天备份，并查看备份和数据是不是在同一块硬盘 */
export const BACKGROUND_KINDS = ['references', 'retry', 'schedule', 'library', 'knowledge', 'terms', 'backup', 'backup_disk'] as const;
export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];
