// 页面也要用，所以不引入校验库和 node 的模块

/** 自动发布的不逐条核对。这两类直接影响设计，返回给 Agent 时带上提醒 */
export const cautionOf = (kind: string) => (['baseline', 'failure_mode'].includes(kind) ? '采用前请结合实际工况确认' : null);

/** 程序提炼的都在可信程度里写明这几个字，人工录入的没有。不能看有没有引文：人工录入的，程序也会补充出处 */
export const EXTRACTED_BY_MODEL = '由大模型提炼';
export const originOf = (credibility: string) => (credibility.includes(EXTRACTED_BY_MODEL) ? '模型从原文提炼' : '人工录入');

/** 处理方式：退回重拆、重新拆解、重新抓取、确认权利要求类型、选定部位、修改、不收录。标为已核对已经取消，只用来显示以前的处理记录 */
export const REVIEW_ACTIONS = ['reviewed', 'returned', 'resplit', 'refetch', 'kinds', 'slots', 'edited', 'dropped'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
