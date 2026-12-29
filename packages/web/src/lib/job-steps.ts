import type { Api } from '@mech-design/server';
import { type JobStep, STEPS_OF } from '@mech-design/shared/job';

type Job = Api['job'];
export interface Step { name: JobStep; state: 'ok' | 'on' | 'bad' | 'later'; logs: Job['logs'] }

const busy = (state?: string) => state === 'queued' || state === 'running';
/** 还会变：自己没做完，或接着提炼设计知识的任务没做完 */
export const stillGoing = (job: Pick<Job, 'state' | 'knowledge'>) => busy(job.state) || busy(job.knowledge?.state);

/** 没有用到的步骤不列；还没走到的照列。重新处理的文件不再提取文字，也列出那一步，提取的文字在里面 */
export function stepsOf({ kind, step, state, logs, document }: Pick<Job, 'kind' | 'step' | 'state' | 'logs' | 'document'>): Step[] {
  const all = STEPS_OF[kind];
  const at = state === 'done' ? all.length : all.indexOf(step);
  return all
    .map((name, i): Step => ({ name, state: i < at ? 'ok' : i > at ? 'later' : state === 'failed' ? 'bad' : 'on', logs: logs.filter((l) => l.step === name) }))
    .filter((s, i) => (s.name === 'place' || state === 'done' ? s.logs.length || i === at || (s.name === 'extract' && document) : true));
}
