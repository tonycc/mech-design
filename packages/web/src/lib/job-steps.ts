import type { Api } from '@mech-design/server';
import { type JobStep, STEPS_OF } from '@mech-design/shared/job';
import { JOB_STATE, type Tone } from './labels.ts';

type Job = Api['job'];
type Current = Pick<Job, 'kind' | 'step' | 'state'>;
type StepState = 'ok' | 'on' | 'bad' | 'later';
export interface Step { name: JobStep; state: StepState; logs: Job['logs'] }

const busy = (state?: string) => state === 'queued' || state === 'running';
/** 还会变：自己没做完，或同一件专利的其他任务没做完 */
export const stillGoing = (job: { state: Job['state']; related: Pick<Job['related'][number], 'state'>[] }) => busy(job.state) || job.related.some((r) => busy(r.state));

/** 没有用到的步骤不列；还没走到的照列。done 是有过记录的步骤 */
export function progressOf({ kind, step, state }: Current, done: JobStep[]): { name: JobStep; state: StepState }[] {
  const all = STEPS_OF[kind];
  const at = state === 'done' ? all.length : all.indexOf(step);
  return all
    .map((name, i) => ({ name, state: (i < at ? 'ok' : i > at ? 'later' : state === 'failed' ? 'bad' : 'on') as StepState }))
    .filter((s, i) => (s.name === 'place' || state === 'done' ? done.includes(s.name) || i === at : true));
}
/** 重新处理的文件不再提取文字，也列出那一步，提取的文字在里面 */
export const stepsOf = ({ logs, document, ...job }: Current & Pick<Job, 'logs' | 'document'>): Step[] =>
  progressOf(job, [...logs.map((l) => l.step), ...(document ? ['extract' as const] : [])]).map((s) => ({ ...s, logs: logs.filter((l) => l.step === s.name) }));

export const STEP_TONE: Record<StepState, Tone> = { ok: 'success', on: 'info', bad: 'danger', later: 'neutral' };
export const stepLabel = (step: StepState, job: Job['state']) => (step === 'on' ? JOB_STATE[job] : { ok: '完成', bad: '失败', later: '未开始' }[step]);
