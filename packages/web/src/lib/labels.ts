import type { BackgroundKind, ChangeKind, DataSourceSettings, JobKind, JobState, LogLevel, ReportStatus, ReportTarget, ReviewAction, Verdict } from '@mech-design/shared';

export type Light = 'RED' | 'YELLOW' | 'WHITE';
export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const regions = new Intl.DisplayNames('zh-CN', { type: 'region' });
export const countryName = (code: string) => (code === 'EP' ? '欧洲' : code === 'TW' ? '台湾' : (regions.of(code) ?? code));

export const LIGHT_NAME: Record<Light, string> = { RED: '红灯', YELLOW: '黄灯', WHITE: '白灯' };
export const LIGHT_TONE: Record<Light, Tone> = { RED: 'danger', YELLOW: 'warning', WHITE: 'neutral' };
/** 查册结论：有效即红灯，失效即白灯 */
export const CHECK_RESULT: Record<Light, string> = { RED: '有效', YELLOW: '存疑', WHITE: '失效' };
export const VERDICT_NAME: Record<Verdict, string> = { complete: '要件齐全', counsel: '代理人判断', depends: '看具体结构', missing: '缺少要件', see_text: '看原文' };
export const RIGHT_TYPE = { invention: '发明', utility_model: '实用新型', design: '外观设计' };
export const CLAIM_KIND = { independent: '独立', dependent: '从属', cross_reference: '引用其他主题', to_confirm: '待人工确认', deleted: '已删除' };
export const KNOWLEDGE_KIND: Record<string, string> = {
  mechanism: '机理', baseline: '设计基线', material: '材料', tolerance: '公差', failure_mode: '失效模式', design_around: '规避参考', term: '术语',
};
/** 常用的生产地和销售地，其余国家从“添加”里选 */
export const COMMON_COUNTRIES = ['CN', 'US', 'JP', 'KR', 'TW', 'DE'];
/** 可以生产或销售的全部国家，与服务端的校验范围相同 */
export { ISO_COUNTRIES as ALL_COUNTRIES } from '@mech-design/shared/country-codes';

export const SOURCE_STATE: Record<DataSourceSettings['state'], string> = { enabled: '启用', disabled: '停用' };
export const SOURCE_TONE: Record<DataSourceSettings['state'], Tone> = { enabled: 'success', disabled: 'neutral' };

export const JOB_KIND: Record<JobKind, string> = { fetch: '手动抓取', upload: '上传原件', document: '处理文档', retry: '自动重试', status: '复查法律状态', members: '查找家族新成员', split: '重新拆解' };
export const BACKGROUND: Record<BackgroundKind, string> = { retry: '自动重试', schedule: '定期任务', publish: '发布已关闭任务的内容' };
export const JOB_STATE: Record<JobState, string> = { queued: '排队中', running: '运行中', done: '完成', needs_slots: '没有写入', failed: '失败', closed: '已关闭' };
export const JOB_TONE: Record<JobState, Tone> = { queued: 'neutral', running: 'info', done: 'success', needs_slots: 'warning', failed: 'danger', closed: 'neutral' };
export const REVIEW_ACTION: Record<ReviewAction, string> = {
  reviewed: '标为已核对', returned: '退回重拆', resplit: '重新拆解', refetch: '重新抓取', kinds: '确认类型', slots: '选定部位', edited: '修改', dropped: '不收录',
};
export const CHANGE_KIND: Record<ChangeKind, string> = { correction: '更正', approval: '审定', term: '标准用语' };
export const REPORT_STATUS: Record<ReportStatus, string> = { open: '待处理', corrected_pending: '已更正，待发布', corrected: '已更正', transferred: '已转去修改记录', rejected: '不是错误' };
export const REPORT_TONE: Record<ReportStatus, Tone> = { open: 'warning', corrected_pending: 'info', corrected: 'success', transferred: 'success', rejected: 'neutral' };
export const REPORT_TARGET: Record<ReportTarget, string> = { patent: '专利', knowledge: '设计知识', structure: '结构方案' };
export const LOG_LEVEL: Record<LogLevel, string> = { ok: '正常', warn: '注意', bad: '失败' };
export const timeText = (t: string | Date | null) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false, dateStyle: 'short', timeStyle: 'short' }) : '');
