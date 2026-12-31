import { originText } from '@mech-design/shared/job';
import { expect, it } from 'vitest';
import { emptyReasons, pageOfJob, type Progress, resultsOf, skipReason, stepsOf, stillGoing } from '../../packages/web/src/lib/job-steps.ts';

const task = (more: Partial<Progress>): Progress => ({ kind: 'fetch', step: 'split', state: 'running', steps: ['fetch', 'publish', 'pdf'], origin: { reason: '首次抓取', via: '命令行' }, distil: null, textless: false, slotted: false, registered: false, apart: false, hasSplit: true, unsplit: false, scanned: false, ...more });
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

it('各步结果列出全部步骤，没有记录的写明原因或状态', () => {
  const logs = (['fetch', 'split', 'split'] as const).map((step, id) => ({ id, step, level: 'ok' as const, message: '示例', loggedAt: new Date() }));
  expect(resultsOf(task({ steps: ['fetch'], slotted: true }), logs).map((s) => [s.no, s.name, s.logs.length, s.note])).toEqual([
    [1, 'fetch', 1, ''], [2, 'place', 0, '跳过：发起时已经指定部位'], [3, 'publish', 0, '跳过：没有新的内容'], [4, 'pdf', 0, '跳过：没有要补存的'],
    [5, 'split', 2, ''], [6, 'publish_split', 0, '未开始'], [7, 'distil', 0, '未开始'],
  ]);
});

it('没有取到正文的，第一步不写完成，拆解写明为什么跳过', () => {
  const t = task({ state: 'done', step: 'publish', steps: ['fetch', 'publish'], textless: true, origin: null });
  expect(stepsOf(t).map((s) => s.label)).toEqual(['没有取到', '跳过', '完成', ...Array(4).fill('跳过')]);
  expect((['place', 'pdf', 'split', 'publish_split', 'distil'] as const).map((s) => skipReason(t, s))).toEqual(['没有记录', '没有记录', '没有权利要求可拆', '没有拆解结果', '没有新的拆解结果']);
});

it('没有提炼的写明原因；以前的任务判断不了时写没有记录，不猜', () => {
  const whole = { state: 'done' as const, step: 'publish_split' as const, steps: ['fetch' as const, 'split' as const, 'publish_split' as const] };
  expect(skipReason(task(whole), 'distil')).toBe('以前入库的专利不自动提炼');
  expect(skipReason(task({ ...whole, registered: true, apart: true }), 'distil')).toBe('另有单独的任务提炼');
  // 登记过不等于提炼过
  expect(skipReason(task({ ...whole, registered: true, hasSplit: false }), 'distil')).toBe('没有拆成的专利');
  expect(skipReason(task({ ...whole, registered: true }), 'distil')).toBe('没有记录');
  expect(skipReason(task({ ...whole, distil: 'closed' }), 'distil')).toBe('提炼已经关闭');
  for (const step of ['place', 'publish', 'pdf', 'split', 'distil'] as const) expect(skipReason(task({ ...whole, origin: null }), step), step).toBe('没有记录');
});

it('后来由别的任务提炼成功的，第 7 步写完成并说明；自己提炼过的不另说明，没做完和失败的不变', () => {
  const whole = { state: 'done' as const, step: 'publish_split' as const, steps: ['fetch' as const, 'split' as const, 'publish_split' as const], apart: true };
  const last = (more: Partial<Progress>) => resultsOf(task({ ...whole, distilledLater: true, ...more }), []).at(-1)!.note;
  expect(stepsOf(task({ ...whole, distilledLater: true })).at(-1)).toMatchObject({ state: 'ok', label: '完成' });
  expect(last({})).toBe('完成：由后来的任务提炼，见处理记录');
  expect(last({ steps: [...whole.steps, 'distil'], distil: 'done' })).toBe('完成');
  // 这次的提炼失败后关闭，留有失败的记录
  const bad = [{ id: 1, step: 'distil' as const, level: 'bad' as const, message: '示例', loggedAt: new Date() }];
  expect(resultsOf(task({ ...whole, distil: 'closed', distilledLater: true }), bad).at(-1)).toMatchObject({ logs: bad, note: '完成：由后来的任务提炼，见处理记录' });
  expect(last({ distilledLater: false })).toBe('跳过：另有单独的任务提炼');
  expect(last({ state: 'failed', step: 'distil' })).toBe('失败');
  expect(last({ state: 'running', step: 'split' })).toBe('未开始');
});

it('以前没有拆成的写明不自动重拆', () => {
  expect(skipReason(task({ state: 'done', unsplit: true }), 'split')).toBe('以前没有拆成的不自动重拆');
});

it('重新处理的文档：提取文字算做完，扫描页以前识别过的不写成没有扫描页', () => {
  const again = task({ kind: 'document', state: 'done', step: 'publish', steps: ['conclusions', 'publish'], scanned: true });
  expect(resultsOf(again, []).slice(0, 2).map((s) => s.note)).toEqual(['完成', '跳过：扫描页以前已经识别过']);
  expect(skipReason({ ...again, scanned: false }, 'scan')).toBe('没有扫描页');
});

it('空的模块按同一件专利的全部任务写明原因', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 0, day)) as never;
  const one = (kind: 'fetch' | 'knowledge' | 'status', state: Progress['state'], day: number, distil: Progress['distil'] = null) => ({ kind, state, distil, startedAt: at(day) });
  const of = (familyId: string | null, ...related: ReturnType<typeof one>[]) => emptyReasons({ kind: 'fetch', state: related.at(-1)!.state, familyId, related });
  // 新的在前，显示的是最早那次
  expect(of(null, one('fetch', 'needs_slots', 1)).patents).toBe('没有写入，等待选定部位');
  expect(of(null, one('fetch', 'failed', 2), one('fetch', 'needs_slots', 1)).patents).toBe('没有取到专利');
  expect(of(null, one('fetch', 'running', 2), one('fetch', 'needs_slots', 1))).toEqual({ patents: '还没有取到专利', conclusions: '还没有开始提炼' });
  expect(of('FAM-1', one('status', 'done', 2), one('fetch', 'done', 1))).toEqual({ patents: '这件专利不在库里', conclusions: '没有提炼过设计知识' });
  for (const [state, text] of [['running', '还没有提炼完'], ['failed', '提炼没有做成'], ['done', '没有提炼出设计知识'], ['closed', '提炼已经关闭']] as const) {
    expect(of('FAM-1', one('knowledge', state, 2), one('fetch', 'done', 1)).conclusions).toBe(text);
    expect(of('FAM-1', one('fetch', 'done', 1, state)).conclusions).toBe(text);
  }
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
