import { originText } from '@mech-design/shared/job';
import { expect, it } from 'vitest';
import { pageOfJob, type Progress, resultsOf, stepsOf, stillGoing } from '../../packages/web/src/lib/job-steps.ts';

const task = (more: Partial<Progress>): Progress => ({ kind: 'fetch', step: 'split', state: 'running', steps: ['fetch', 'publish', 'pdf'], ...more });
const brief = (more: Partial<Progress>) => stepsOf(task(more)).map((s) => s.label);

it('抓取一直列出 7 步，走过却没有记录的写明跳过，后面的写明未开始', () => {
  expect(brief({})).toEqual(['完成', '跳过', '完成', '完成', '运行中', '未开始', '未开始']);
  expect(brief({ state: 'done', step: 'publish_split', steps: ['fetch', 'place', 'publish', 'pdf', 'split', 'publish_split'] })).toEqual([...Array(6).fill('完成'), '跳过']);
  expect(stepsOf(task({})).at(-1)!.name).toBe('distil');
});

it('停在哪一步，那一步就写明为什么停', () => {
  for (const [state, label, tone] of [['queued', '排队中', 'on'], ['failed', '失败', 'bad'], ['needs_slots', '没有写入', 'hold'], ['closed', '已关闭', 'hold']] as const) {
    expect(stepsOf(task({ state }))[4], state).toMatchObject({ label, state: tone });
  }
  expect(brief({ state: 'failed', step: 'distil', steps: ['fetch', 'place', 'publish', 'pdf', 'split', 'publish_split'] })).toEqual([...Array(6).fill('完成'), '失败']);
});

it('各步结果只列有记录的，编号与步骤条相同', () => {
  const logs = (['fetch', 'split', 'split'] as const).map((step, id) => ({ id, step, level: 'ok' as const, message: '示例', loggedAt: new Date() }));
  expect(resultsOf('fetch', logs).map((s) => [s.no, s.name, s.logs.length])).toEqual([[1, 'fetch', 1], [5, 'split', 2]]);
});

it('自己做完了，同一件专利的其他任务没做完时继续读取', () => {
  const related = (...states: Progress['state'][]) => states.map((state) => ({ state }));
  expect(stillGoing({ state: 'running', related: [] })).toBe(true);
  expect(stillGoing({ state: 'done', related: related('done', 'queued') })).toBe(true);
  expect(stillGoing({ state: 'done', related: related('running') })).toBe(true);
  expect(stillGoing({ state: 'done', related: related('done', 'failed') })).toBe(false);
  expect(stillGoing({ state: 'failed', related: [] })).toBe(false);
});

it('返回打开它的那个列表；地址里写错的按任务的种类', () => {
  expect(pageOfJob('fetch', 'split')).toBe('fetch');
  expect(pageOfJob(undefined, 'split')).toBe('review');
  expect(pageOfJob('nope', 'document')).toBe('upload');
});

it('发起方式：人发起的写明是谁、在哪里，系统的只写来处', () => {
  expect(originText({ reason: '首次抓取', by: '示例负责人', via: '专利抓取' })).toBe('示例负责人在“专利抓取”中发起');
  expect(originText({ reason: '退回重拆', by: '示例负责人' })).toBe('示例负责人发起');
  expect(originText({ reason: '专利拆解完成', via: '系统自动' })).toBe('系统自动');
});
