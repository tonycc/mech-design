import { expect, it } from 'vitest';
import { stepsOf, stillGoing } from '../../packages/web/src/lib/job-steps.ts';

type Job = Parameters<typeof stepsOf>[0];
const log = (step: Job['step']) => ({ id: 1, step, level: 'ok', message: '示例', loggedAt: '2026-01-01' }) as unknown as Job['logs'][number];
const job = (more: Partial<Job>): Job => ({ kind: 'document', step: 'conclusions', state: 'running', logs: [], document: null, ...more });
const brief = (more: Partial<Job>) => stepsOf(job(more)).map((s) => [s.name, s.state]);

it('重新处理的文件没有再提取文字，做完后仍列出那一步；其余没有用到的不列', () => {
  const document = {} as Job['document'];
  const logs = [log('conclusions'), log('publish')];
  expect(brief({ state: 'done', step: 'publish', logs, document })).toEqual([['extract', 'ok'], ['conclusions', 'ok'], ['publish', 'ok']]);
  expect(brief({ state: 'done', step: 'publish', logs })).toEqual([['conclusions', 'ok'], ['publish', 'ok']]);
});

it('没有做完的照列还没走到的步骤，失败的标在出错的那一步', () => {
  expect(brief({ state: 'failed' })).toEqual([['extract', 'ok'], ['scan', 'ok'], ['conclusions', 'bad'], ['review', 'later'], ['terms', 'later'], ['publish', 'later']]);
  expect(brief({})[2]).toEqual(['conclusions', 'on']);
});

it('抓取完成后，接着提炼设计知识的任务没做完时继续读取', () => {
  const knowledge = (state: Job['state']) => ({ id: 2, state, problem: null }) as Parameters<typeof stillGoing>[0]['knowledge'];
  expect(stillGoing({ state: 'running', knowledge: null })).toBe(true);
  expect(stillGoing({ state: 'done', knowledge: knowledge('queued') })).toBe(true);
  expect(stillGoing({ state: 'done', knowledge: knowledge('running') })).toBe(true);
  expect(stillGoing({ state: 'done', knowledge: knowledge('done') })).toBe(false);
  expect(stillGoing({ state: 'failed', knowledge: null })).toBe(false);
});
