// 页面也要用，所以不引入校验库和 node 的模块

/** 自动发布的不逐条核对。这两类直接影响设计，返回给 Agent 时带上提醒 */
export const cautionOf = (kind: string) => (['baseline', 'failure_mode'].includes(kind) ? '采用前请结合实际工况确认' : null);

/** 程序提炼的都在可信程度里写明这几个字，人工录入的没有。不能看有没有引文：人工录入的，程序也会补充出处 */
export const EXTRACTED_BY_MODEL = '由大模型提炼';
export const originOf = (credibility: string) => (credibility.includes(EXTRACTED_BY_MODEL) ? '模型从原文提炼' : '人工录入');

/** 单条结论要人做哪一件事：选以哪国为准、判断是不是同一条、核对改好的写法、选部位、补单位；说不准的核对整条 */
export const CONCLUSION_TASKS = ['versions', 'repeat', 'writing', 'slot', 'unit', 'check'] as const;
export type ConclusionTask = (typeof CONCLUSION_TASKS)[number];

/** 原因里的每一句对应哪一件事。写原因的地方改了说法，这里要一起改 */
const CAUSES: [ConclusionTask, RegExp][] = [
  // 后面跟着另一条的正文；还提到以前不收录、已删掉的，要看整条原因
  ['repeat', /(?:可能与另一条结论重复，出自同一处原文|复核认为与 \S+ 意思相同，没有自动合并)：(?:(?!。相关的旧结论：)[\s\S])*/],
  ['versions', /与[^；：]*的原文不一致/],
  ['slot', /这是失效模式，却没有写明部位(?:；处理时只能按机理收录)?/],
  ['unit', /有数值没有单位：[^；]*/g],
  ['writing', /(?:结论|适用条件|对应措施)里的“[^”]*”写法不清（是分数），小数用小数点，不分节，乘方写成 10\^5/g],
  ['writing', /单位 [^；]* 不在允许的单位表内/g],
];
/** 只有一种原因、对应的内容又齐全的，才按那一件事处理；有别的原因的核对整条，免得漏看 */
export function taskOf(reason: string, has: { /** 与已发布的一条有关，要选换掉还是另存 */ related: boolean; versions: boolean; twin: boolean; /** 分数和单位都已改成能用的写法 */ tidied: boolean }): ConclusionTask {
  if (has.related) return 'check';
  let rest = reason;
  const found = new Set<ConclusionTask>();
  for (const [task, cause] of CAUSES) {
    const next = rest.replace(cause, '');
    if (next !== rest) found.add(task);
    rest = next;
  }
  const [task] = found;
  if (found.size !== 1 || !task || /[^；。\s]/.test(rest)) return 'check';
  if ((task === 'versions' && !has.versions) || (task === 'repeat' && !has.twin) || (task === 'writing' && !has.tidied)) return 'check';
  return task;
}

/** 处理方式：退回重拆、重新拆解、重新抓取、确认权利要求类型、选定部位、修改、不收录。标为已核对已经取消，只用来显示以前的处理记录 */
export const REVIEW_ACTIONS = ['reviewed', 'returned', 'resplit', 'refetch', 'kinds', 'slots', 'edited', 'dropped'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
