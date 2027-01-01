// 门户和生成的页面共用的叫法

import type { Comparison } from './structure.ts';

/** 以前把“技术特征”写作“要件”，把模型取的名称叫“候选用语”。已经存下的比对结果、原因和日志不改写，显示时换成现在的叫法；专利原文不能用它 */
export const currentWording = (text: string) => text.replaceAll('要件', '技术特征').replaceAll('用到的候选用语还没有确定含义', '用到的名称还没有人确认过').replaceAll('候选用语', '模型取的名称');

export const LIGHT_NAME = { RED: '红灯', YELLOW: '黄灯', WHITE: '白灯' };
export const VERDICT_NAME = { complete: '技术特征齐全', counsel: '代理人判断', depends: '看具体结构', missing: '缺少技术特征', see_text: '看原文' };
/** 因为原文写“甲或乙”而没有判缺少的，写明原因 */
export const CHOICE_NOTE = '原文是择一写法';
export const isChoice = (c: Pick<Comparison, 'verdict' | 'claims'>) => c.verdict === 'depends' && c.claims.some((x) => x.elements.some((e) => e.choice));
export const RIGHT_TYPE = { invention: '发明', utility_model: '实用新型', design: '外观设计' };
export const CLAIM_KIND = { independent: '独立', dependent: '从属', cross_reference: '引用其他主题', to_confirm: '待人工确认', deleted: '已删除' };
/** 记录的种类 */
export const RECORD_NAME = { domain: '品类', family: '专利家族', patent: '专利', text: '专利原文', knowledge: '设计知识', reference: '出处', coverage: '采集记录' };
export type RecordName = keyof typeof RECORD_NAME;
export const KNOWLEDGE_KIND: Record<string, string> = {
  mechanism: '机理', baseline: '设计基线', material: '材料', tolerance: '公差', failure_mode: '失效模式', design_around: '规避参考', term: '术语',
};
