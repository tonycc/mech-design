import { MODEL_STEP_NAME, type ModelStep } from './model.ts';

export interface MethodStep {
  name: string;
  by: '程序' | '研发负责人' | { model: ModelStep };
  checks: string;
  otherwise: string;
  /** 已经能运行；做完一步改一步，说明须与实际运行一致 */
  open: boolean;
}

const step = (name: string, by: '程序' | '研发负责人', checks: string, otherwise: string, open = false): MethodStep => ({ name, by, checks, otherwise, open });
const byModel = (model: ModelStep, checks: string, otherwise: string, open = false): MethodStep => ({ name: MODEL_STEP_NAME[model], by: { model }, checks, otherwise, open });
const approval = step('审定', '研发负责人', '设计基线和失效模式', '审定前不用于判定');

/** 两条处理流程。检查规则由程序固定，不能在页面上关闭 */
export const METHODS: Record<'patent' | 'document', { name: string; steps: MethodStep[] }> = {
  patent: {
    name: '专利',
    steps: [
      step('查找家族', '程序', '沿同族、母案和分案查找，与已入库的逐件对账', '输入的这一件取不到就停止，不写入', true),
      step('抓取原文', '程序', '语种与该国一致，不收机器翻译', '按数据源的设置重试；仍取不到的标黄灯“未取到原文”，说明书不全的照常使用权利要求；都会稍后自动再取，其余继续；未取到原文的列入待处理，可以立即再取', true),
      step('解析权利要求', '程序', '条数、编号、独立项和引用关系', '标黄灯“解析失败”，稍后自动再取；类型判断不了的进入待处理，由人确认', true),
      byModel('split', '每条独立权利要求都拆，没有现成用语的列为候选', '自动重拆，最多拆 3 次', true),
      step('核对引文', '程序', '逐字出自该条原文，拼起来覆盖全文', '自动重拆，仍不通过的标为未拆解，进入待处理', true),
      byModel('review', '译述与原文相符，没有多写或漏写；主要结构都有用语，正式用语与原文相符', '只改没有通过的要件，最多拆 3 次，仍不通过的标为未拆解，进入待处理；候选用语不够准确的照常通过，疑问在处理候选用语时显示', true),
      byModel('slots', '选自该品类的部位，拿不准的一并标上', '没有完成的下次补标；新家族先标注，标出一处就写入，一处也定不下来的进入待处理', true),
      step('发布', '程序', '新家族已指明品类、标有部位；全部记录通过检查', '没有指明品类的只列出成员；某一件不合格的标为“解析失败”，其余照常发布；其他地方不合格就都不写入', true),
      byModel('knowledge', '机理、失效模式取自说明书，规避参考取自各国要件差异', '没有的不写'),
      step('核对出处', '程序', '引文逐字出自原文，数值也在引文里', '自动重新提炼，仍不通过的进入待处理'),
      byModel('knowledge_review', '原文能支持结论', '自动重新提炼，仍不通过的进入待处理'),
      step('发布设计知识', '程序', '以上全部通过', '进入待处理'),
      approval,
    ],
  },
  document: {
    name: '论文、标准与手册',
    steps: [
      step('保存原件', '程序', '按校验值去重', '提示已有同一文件', true),
      step('提取文字', '程序', '逐页看有没有文字层；没有文字、文字是乱码，或整页是图片而文字很少的算扫描页。HTML 按章节、TXT 按行定位', '扫描页交给下一步；空白页跳过；画不出来的页列在任务里', true),
      byModel('scan', '只识别扫描页，一页问一次；没有扫描页的不用设置模型', '识别不清或没有识别出文字的页列在任务里，不从中提炼', true),
      byModel('conclusions', '每条只说一件事，带逐字引文和页码', '自动重拆，最多拆 3 次', true),
      step('检查来源与单位', '程序', '引文逐字出自所标的页，数值和单位也在引文里；有数值就有单位，且在允许的单位表内；结论不与引文矛盾，也不照抄原文', '自动重拆，仍不通过的进入待处理；原文没有写单位、单位不在表内的直接进入待处理，不补单位', true),
      byModel('terms', '没有现成用语的列为候选', '按候选用语先发布；对应不成的照常发布结论，并在任务里注明', true),
      step('发布', '程序', '重新读取记录，再核对一遍，全部通过', '不合格的进入待处理，其余照常发布', true),
      approval,
    ],
  },
};
