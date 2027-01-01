import type { BackgroundKind, ChangeKind, DataSourceSettings, JobKind, JobState, LogLevel, ReportStatus, ReportTarget, ReviewAction } from '@mech-design/shared';

export { CLAIM_KIND, KNOWLEDGE_KIND, LIGHT_NAME, RECORD_NAME, RIGHT_TYPE, VERDICT_NAME, currentWording } from '@mech-design/shared/labels';

export type Light = 'RED' | 'YELLOW' | 'WHITE';
export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export { countryName } from '@mech-design/shared/country-codes';

export const LIGHT_TONE: Record<Light, Tone> = { RED: 'danger', YELLOW: 'warning', WHITE: 'neutral' };
/** 查册结论：有效即红灯，失效即白灯 */
export const CHECK_RESULT: Record<Light, string> = { RED: '有效', YELLOW: '存疑', WHITE: '失效' };
/** 常用的生产地和销售地，其余国家从“添加”里选 */
export const COMMON_COUNTRIES = ['CN', 'US', 'JP', 'KR', 'TW', 'DE'];
/** 可以生产或销售的全部国家，与服务端的校验范围相同 */
export { ISO_COUNTRIES as ALL_COUNTRIES } from '@mech-design/shared/country-codes';

export const SOURCE_STATE: Record<DataSourceSettings['state'], string> = { enabled: '启用', disabled: '停用' };
export const SOURCE_TONE: Record<DataSourceSettings['state'], Tone> = { enabled: 'success', disabled: 'neutral' };

export const JOB_KIND: Record<JobKind, string> = { fetch: '手动抓取', upload: '上传原件', document: '处理文档', retry: '自动重试', status: '复查法律状态', members: '查找家族新成员', split: '重新拆解', label: '补标部位', knowledge: '提炼设计知识', pdf: '补抓 PDF', merge: '归并零件名称' };
/** 任务做的是哪一件；补标部位和归并名称的是一个品类 */
export const jobName = (j: { kind: JobKind; request: string; title: string | null; publication: string | null }) => (j.kind === 'label' || j.kind === 'merge' ? (j.title ?? j.request) : (j.publication ?? j.request));
export const BACKGROUND: Record<BackgroundKind, string> = { references: '登记上传的出处', retry: '自动重试', schedule: '定期任务', library: '核对知识库', knowledge: '重新提炼设计知识', terms: '归并零件名称', backup: '每日备份', backup_disk: '备份位置' };
export const JOB_STATE: Record<JobState, string> = { queued: '排队中', running: '运行中', done: '完成', needs_slots: '没有写入', failed: '失败', closed: '已关闭' };
export const JOB_TONE: Record<JobState, Tone> = { queued: 'neutral', running: 'info', done: 'success', needs_slots: 'warning', failed: 'danger', closed: 'neutral' };
/** 任务的状态；做完了却没有取到正文的另外写明 */
export const jobTag = ({ state, textless }: { state: JobState; textless?: boolean }): { tone: Tone; label: string } =>
  textless ? { tone: 'warning', label: NO_TEXT } : { tone: JOB_TONE[state], label: JOB_STATE[state] };
export const NO_TEXT = '没有取到正文';
export const REVIEW_ACTION: Record<ReviewAction, string> = {
  reviewed: '标为已核对', returned: '退回重拆', resplit: '重新拆解', refetch: '重新抓取', kinds: '确认类型', slots: '选定部位', edited: '修改', dropped: '不收录',
};
export const CHANGE_KIND: Record<ChangeKind, string> = { correction: '更正', approval: '审定', term: '标准用语', term_split: '拆开名称', coverage: '采集记录', register: '官方查册', restore: '恢复' };
export type CoverageState = 'pending' | 'covered' | 'expired' | 'uncovered';
export const COVERAGE_STATE: Record<CoverageState, string> = { pending: '待发布', covered: '已覆盖', expired: '已过期，未覆盖', uncovered: '未覆盖' };
export const COVERAGE_TONE: Record<CoverageState, Tone> = { pending: 'info', covered: 'success', expired: 'warning', uncovered: 'warning' };
export const REPORT_STATUS: Record<ReportStatus, string> = { open: '待处理', corrected_pending: '已更正，待发布', corrected: '已更正', transferred: '已转去修改记录', rejected: '不是错误' };
export const REPORT_TONE: Record<ReportStatus, Tone> = { open: 'warning', corrected_pending: 'info', corrected: 'success', transferred: 'success', rejected: 'neutral' };
export const REPORT_TARGET: Record<ReportTarget, string> = { patent: '专利', knowledge: '设计知识', structure: '结构方案' };
export const LOG_LEVEL: Record<LogLevel, string> = { ok: '正常', warn: '注意', bad: '失败' };
export const timeText = (t: string | Date | null) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false, dateStyle: 'short', timeStyle: 'short' }) : '');
