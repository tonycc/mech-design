import type { Api } from '@mech-design/server';
import { JOB_PAGE, JOB_PAGES, type JobKind, type JobPage, type JobState, type ShownStep, STEPS_OF } from '@mech-design/shared/job';
import { JOB_STATE } from './labels.ts';

type Job = Api['job'];
/** 一个任务走到哪里；steps 是有过记录的步骤 */
export type Progress = Pick<Job, 'kind' | 'step' | 'state' | 'steps' | 'origin' | 'distil' | 'textless' | 'slotted' | 'registered' | 'apart' | 'hasSplit' | 'unsplit' | 'scanned'> & Partial<Pick<Job, 'distilledLater'>>;
type StepState = 'ok' | 'skip' | 'later' | 'bad' | 'hold' | 'on';
export interface Step { name: ShownStep; state: StepState; label: string }

export const isBusy = (state?: JobState | null) => state === 'queued' || state === 'running';
/** 还会变：自己没做完，或同一件专利的其他任务没做完 */
export const stillGoing = (job: { state: JobState; related: { state: JobState }[] }) => isBusy(job.state) || job.related.some((r) => isBusy(r.state));

/** 停在这一步时怎么显示 */
const STOPPED: Record<JobState, StepState> = { queued: 'on', running: 'on', done: 'ok', needs_slots: 'hold', failed: 'bad', closed: 'hold' };
/** 列出全部步骤，编号不变。走过了却没有记录的，是这次用不到 */
export function stepsOf({ kind, step, state, steps, textless, distilledLater }: Progress): Step[] {
  const all = STEPS_OF[kind];
  const at = state === 'done' ? all.length : all.indexOf(step);
  return all.map((name, i) => {
    if (i > at) return { name, state: 'later', label: '未开始' };
    if (i === at) return { name, state: STOPPED[state], label: JOB_STATE[state] };
    if (name === 'fetch' && textless) return { name, state: 'hold', label: '没有取到' };
    // 上面的处理过程按整件专利看；处理记录里的每一条只写自己做了什么，不带 distilledLater
    if (name === 'distil' && distilledLater) return { name, state: 'ok', label: '完成' };
    // 重新处理的文件不再提取文字，也就没有记录；没有提取完的走不到后面
    return steps.includes(name) || name === 'extract' ? { name, state: 'ok', label: '完成' } : { name, state: 'skip', label: '跳过' };
  });
}

const UNKNOWN = '没有记录';
/** 为什么跳过。只写能从任务判断的；开始记录发起原因以前的任务，有的步骤当时还没有，判断不了 */
export function skipReason({ kind, steps, origin, distil, textless, slotted, registered, apart, hasSplit, unsplit, scanned }: Progress, name: ShownStep): string {
  const known = (reason: string) => (origin ? reason : UNKNOWN);
  switch (name) {
    case 'place': return slotted ? '发起时已经指定部位' : known('沿用原来的部位');
    case 'publish': return known('没有新的内容');
    case 'pdf': return known('没有要补存的');
    case 'split': return textless ? '没有权利要求可拆' : known(unsplit ? '以前没有拆成的不自动重拆' : '没有等待拆解的专利');
    case 'publish_split': return steps.includes('split') ? known('没有新的拆解结果') : '没有拆解结果';
    case 'distil':
      if (distil === 'closed') return '提炼已经关闭';
      if (!steps.includes('publish_split')) return '没有新的拆解结果';
      if (apart) return '另有单独的任务提炼';
      if (!hasSplit) return known('没有拆成的专利');
      return registered ? UNKNOWN : known('以前入库的专利不自动提炼');
    case 'scan': return scanned ? '扫描页以前已经识别过' : '没有扫描页';
    case 'conclusions': return known('没有新的内容要拆');
    case 'compare': return known('没有要比对的');
    case 'review': return known(kind === 'document' ? '没有要复核的结论' : '没有要复核的设计知识');
    case 'terms': return known('没有要对应的用语');
    default: return UNKNOWN;
  }
}

/** 每一步的结果，没有记录的写明原因或状态；由后来的任务提炼的，这次留有失败的记录也要写明，否则与“完成”矛盾 */
export const resultsOf = (task: Progress, logs: Job['logs']) =>
  stepsOf(task).map(({ name, state, label }, i) => {
    const own = logs.filter((l) => l.step === name);
    const later = name === 'distil' && state === 'ok' && !task.steps.includes(name);
    const note = state === 'skip' ? `${label}：${skipReason(task, name)}` : later ? `${label}：由后来的任务提炼，见处理记录` : label;
    return { no: i + 1, name, logs: own, note: later || !own.length ? note : '' };
  });

type Shown = Pick<Job, 'kind' | 'state' | 'familyId'> & { related: Pick<Job['related'][number], 'kind' | 'state' | 'distil' | 'startedAt'>[] };
/** 没有内容的模块照样显示，写明为什么没有。同一件专利的其他任务也要看，不只看显示的这一次 */
export function emptyReasons({ kind, state, familyId, related }: Shown): { patents: string; conclusions: string } {
  const last = related.filter((r) => r.kind === 'fetch' || r.kind === 'upload').sort((a, b) => Date.parse(String(b.startedAt)) - Date.parse(String(a.startedAt)))[0]?.state ?? state;
  const patents = isBusy(last) ? '还没有取到专利' : last === 'needs_slots' ? '没有写入，等待选定部位' : familyId ? '这件专利不在库里' : '没有取到专利';
  if (kind === 'document') return { patents, conclusions: state === 'done' ? '没有拆出结论' : '还没有拆出结论' };
  const distils = related.flatMap((r) => (r.kind === 'knowledge' ? r.state : r.distil) ?? []);
  const conclusions = distils.some(isBusy) ? '还没有提炼完' : distils[0] === 'failed' ? '提炼没有做成' : distils.includes('done') ? '没有提炼出设计知识'
    : distils.length ? '提炼已经关闭' : isBusy(last) ? '还没有开始提炼' : '没有提炼过设计知识';
  return { patents, conclusions };
}

/** 任务详情返回哪个列表：从“专利抓取”打开的都回到那里，其余按任务的种类 */
export const pageOfJob = (via: unknown, kind: JobKind): JobPage => JOB_PAGES.find((p) => p === via) ?? JOB_PAGE[kind];
