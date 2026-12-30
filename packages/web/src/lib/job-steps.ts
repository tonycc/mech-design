import type { Api } from '@mech-design/server';
import { JOB_PAGE, JOB_PAGES, type JobKind, type JobPage, type JobState, type ShownStep, STEPS_OF } from '@mech-design/shared/job';
import { JOB_STATE } from './labels.ts';

type Job = Api['job'];
/** 一个任务走到哪里；steps 是有过记录的步骤 */
export type Progress = Pick<Job, 'kind' | 'step' | 'state' | 'steps' | 'origin' | 'distil' | 'textless' | 'slotted' | 'extracted'>;
type StepState = 'ok' | 'skip' | 'later' | 'bad' | 'hold' | 'on';
export interface Step { name: ShownStep; state: StepState; label: string }

export const isBusy = (state?: JobState | null) => state === 'queued' || state === 'running';
/** 还会变：自己没做完，或同一件专利的其他任务没做完 */
export const stillGoing = (job: { state: JobState; related: { state: JobState }[] }) => isBusy(job.state) || job.related.some((r) => isBusy(r.state));

/** 停在这一步时怎么显示 */
const STOPPED: Record<JobState, StepState> = { queued: 'on', running: 'on', done: 'ok', needs_slots: 'hold', failed: 'bad', closed: 'hold' };
/** 列出全部步骤，编号不变。走过了却没有记录的，是这次用不到 */
export function stepsOf({ kind, step, state, steps, textless }: Progress): Step[] {
  const all = STEPS_OF[kind];
  const at = state === 'done' ? all.length : all.indexOf(step);
  return all.map((name, i) => {
    if (i > at) return { name, state: 'later', label: '未开始' };
    if (i === at) return { name, state: STOPPED[state], label: JOB_STATE[state] };
    if (name === 'fetch' && textless) return { name, state: 'hold', label: '没有取到' };
    return steps.includes(name) ? { name, state: 'ok', label: '完成' } : { name, state: 'skip', label: '跳过' };
  });
}

const UNKNOWN = '没有记录';
/** 为什么跳过。只写能从任务判断的；开始记录发起原因以前的任务，有的步骤当时还没有，判断不了 */
export function skipReason({ kind, steps, origin, distil, textless, slotted, extracted }: Progress, name: ShownStep): string {
  const known = (reason: string) => (origin ? reason : UNKNOWN);
  switch (name) {
    case 'place': return slotted ? '发起时已经指定部位' : known('沿用原来的部位');
    case 'publish': return known('没有新的内容');
    case 'pdf': return known('没有要补存的');
    case 'split': return textless ? '没有权利要求可拆' : known('没有等待拆解的专利');
    case 'publish_split': return steps.includes('split') ? known('没有新的拆解结果') : '没有拆解结果';
    case 'distil':
      if (distil === 'closed') return '提炼已经关闭';
      if (!steps.includes('publish_split')) return '没有新的拆解结果';
      return known(extracted ? '另有单独的任务提炼' : '以前入库的专利不自动提炼');
    case 'scan': return '没有扫描页';
    case 'conclusions': return known('没有新的内容要拆');
    case 'compare': return known('没有要比对的');
    case 'review': return known(kind === 'document' ? '没有要复核的结论' : '没有要复核的设计知识');
    case 'terms': return known('没有要对应的用语');
    default: return UNKNOWN;
  }
}

/** 每一步的结果，没有记录的写明原因或状态 */
export const resultsOf = (task: Progress, logs: Job['logs']) =>
  stepsOf(task).map(({ name, state, label }, i) => ({ no: i + 1, name, logs: logs.filter((l) => l.step === name), note: state === 'skip' ? `${label}：${skipReason(task, name)}` : label }));

/** 任务详情返回哪个列表：从“专利抓取”打开的都回到那里，其余按任务的种类 */
export const pageOfJob = (via: unknown, kind: JobKind): JobPage => JOB_PAGES.find((p) => p === via) ?? JOB_PAGE[kind];
