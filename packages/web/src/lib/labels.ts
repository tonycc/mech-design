import type { DataSourceInput, Verdict } from '@mech-design/shared';

export type Light = 'RED' | 'YELLOW' | 'WHITE';
export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const regions = new Intl.DisplayNames('zh-CN', { type: 'region' });
export const countryName = (code: string) => (code === 'EP' ? '欧洲' : code === 'TW' ? '台湾' : (regions.of(code) ?? code));

export const LIGHT_NAME: Record<Light, string> = { RED: '红灯', YELLOW: '黄灯', WHITE: '白灯' };
export const LIGHT_TONE: Record<Light, Tone> = { RED: 'danger', YELLOW: 'warning', WHITE: 'neutral' };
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

export const SOURCE_KIND: Record<DataSourceInput['kind'], string> = { patent: '专利', paper: '论文', standard_manual: '标准与手册', vendor: '厂商资料' };
export const SOURCE_USE: Record<DataSourceInput['uses'][number], string> = { search: '检索', fetch: '抓取', check: '核对', register: '查册' };
export const SOURCE_METHOD: Record<DataSourceInput['method'], string> = { by_number: '按编号抓取', api: '接口调取', import_list: '人工检索后导入清单', upload: '上传文件', link_only: '只登记链接' };
export const SOURCE_STATE: Record<DataSourceInput['state'], string> = { to_confirm: '待确认', enabled: '启用', disabled: '停用' };
export const SOURCE_TONE: Record<DataSourceInput['state'], Tone> = { to_confirm: 'warning', enabled: 'success', disabled: 'neutral' };
