import { expect, it } from 'vitest';
import { composeSummary, readLibrary } from '@mech-design/wiki-compiler';
import { DEMO } from '../library.ts';

const family = readLibrary(DEMO).families[0]!;
/** 依次给出摘要和复核结论，最后一个一直用 */
function model(written: unknown[], checked: unknown[]) {
  const asked: { step: string; prompt: string }[] = [];
  const ask = async (step: string, { prompt }: { prompt: string }) => {
    const n = asked.filter((a) => a.step === step).length;
    asked.push({ step, prompt });
    const list = step === 'summary' ? written : checked;
    return JSON.stringify(list[Math.min(n, list.length - 1)]);
  };
  return { ask: ask as Parameters<typeof composeSummary>[0], asked, steps: () => asked.map((a) => a.step) };
}
const ok = { ok: true, problem: '' };

it('写一次、复核一次；给模型看的是同族各件的独立权利要求', async () => {
  const m = model([{ summary: '合页的销轴' }], [ok]);
  expect(await composeSummary(m.ask, family)).toEqual({ summary: '合页的销轴' });
  expect(m.steps()).toEqual(['summary', 'summary_review']);
  for (const mark of ['【US90000001 权利要求 1】', '【US90000001 权利要求 3】', '【KR1020900000002 权利要求 1】']) expect(m.asked[0]!.prompt).toContain(mark);
  expect(m.asked[0]!.prompt).not.toContain('【US90000001 权利要求 2】');
  expect(m.asked[1]!.prompt).toContain('摘要：合页的销轴');
});
it('没有通过复核的带原因重写一次', async () => {
  const m = model([{ summary: '第一版' }, { summary: '第二版' }], [{ ok: false, problem: '漏了压入页板的一种' }, ok]);
  expect(await composeSummary(m.ask, family)).toEqual({ summary: '第二版' });
  expect(m.asked[2]!.prompt).toMatch(/上次写的摘要：第一版\n没有通过：漏了压入页板的一种/);
});
it('重写仍不通过的用最后一版，附上指出的问题，不再重写', async () => {
  const m = model([{ summary: '第一版' }, { summary: '第二版' }], [{ ok: false, problem: '漏了一种' }, { ok: false, problem: '仍漏了一种' }]);
  expect(await composeSummary(m.ask, family)).toEqual({ summary: '第二版', problem: '仍漏了一种' });
  expect(m.steps()).toEqual(['summary', 'summary_review', 'summary', 'summary_review']);
});
it('太长的、不合格却没有写原因的，再问一次；还是不行就报错', async () => {
  const m = model([{ summary: '长'.repeat(1001) }, { summary: '短的' }], [{ ok: false }, ok]);
  expect(await composeSummary(m.ask, family)).toEqual({ summary: '短的' });
  await expect(composeSummary(model([{ summary: '长'.repeat(1001) }], [ok]).ask, family)).rejects.toThrow('太长');
});
