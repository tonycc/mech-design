import { expect, it } from 'vitest';
import { progressOf, stepsOf, stillGoing } from '../../packages/web/src/lib/job-steps.ts';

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

it('没有记录的“标注部位”不列，正停在这一步的照列', () => {
  const names = (step: Job['step'], state: Job['state'], done: Job['step'][] = []) => progressOf({ kind: 'fetch', step, state }, done).map((s) => s.name);
  expect(names('split', 'running', ['fetch', 'publish'])).toEqual(['fetch', 'publish', 'pdf', 'split', 'publish_split']);
  expect(names('place', 'needs_slots')).toContain('place');
});

it('自己做完了，同一件专利的其他任务没做完时继续读取', () => {
  const related = (...states: Job['state'][]) => states.map((state) => ({ state }));
  expect(stillGoing({ state: 'running', related: [] })).toBe(true);
  expect(stillGoing({ state: 'done', related: related('done', 'queued') })).toBe(true);
  expect(stillGoing({ state: 'done', related: related('running') })).toBe(true);
  expect(stillGoing({ state: 'done', related: related('done', 'failed') })).toBe(false);
  expect(stillGoing({ state: 'failed', related: [] })).toBe(false);
});
