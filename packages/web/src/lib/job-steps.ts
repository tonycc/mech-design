import type { Api } from '@mech-design/server';
import { JOB_PAGE, JOB_PAGES, type JobKind, type JobPage, type JobState, type ShownStep, STEPS_OF } from '@mech-design/shared/job';
import { JOB_STATE } from './labels.ts';

type Job = Api['job'];
/** 一个任务走到哪里；steps 是有过记录的步骤 */
export type Progress = Pick<Job, 'kind' | 'step' | 'state' | 'steps'>;
type StepState = 'ok' | 'skip' | 'later' | 'bad' | 'hold' | 'on';
export interface Step { name: ShownStep; state: StepState; label: string }

export const isBusy = (state?: JobState | null) => state === 'queued' || state === 'running';
/** 还会变：自己没做完，或同一件专利的其他任务没做完 */
export const stillGoing = (job: { state: JobState; related: { state: JobState }[] }) => isBusy(job.state) || job.related.some((r) => isBusy(r.state));

/** 停在这一步时怎么显示 */
const STOPPED: Record<JobState, StepState> = { queued: 'on', running: 'on', done: 'ok', needs_slots: 'hold', failed: 'bad', closed: 'hold' };
/** 列出全部步骤，编号不变。走过了却没有记录的，是这次用不到 */
export function stepsOf({ kind, step, state, steps }: Progress): Step[] {
  const all = STEPS_OF[kind];
  const at = state === 'done' ? all.length : all.indexOf(step);
  return all.map((name, i) => {
    if (i > at) return { name, state: 'later', label: '未开始' };
    if (i === at) return { name, state: STOPPED[state], label: JOB_STATE[state] };
    return steps.includes(name) ? { name, state: 'ok', label: '完成' } : { name, state: 'skip', label: '跳过' };
  });
}

/** 有记录的步骤和它的编号 */
export const resultsOf = (kind: Job['kind'], logs: Job['logs']) =>
  STEPS_OF[kind].map((name, i) => ({ no: i + 1, name, logs: logs.filter((l) => l.step === name) })).filter((s) => s.logs.length);

/** 任务详情返回哪个列表：从“专利抓取”打开的都回到那里，其余按任务的种类 */
export const pageOfJob = (via: unknown, kind: JobKind): JobPage => JOB_PAGES.find((p) => p === via) ?? JOB_PAGE[kind];
