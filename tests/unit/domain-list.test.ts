import { expect, it } from 'vitest';
import { PAGE_SIZE, pickDomains } from '../../packages/web/src/lib/domains.ts';

type Domain = Parameters<typeof pickDomains>[0][number];
const domain = (n: number, more: Partial<Domain> = {}): Domain => ({ id: `demo-${n}`, name: `虚构品类 ${n}`, terms: 0, removable: true, slots: [{ id: `part_${n}`, name: `部位 ${n}`, families: 0, knowledge: 0, removable: false }], ...more });
const all = Array.from({ length: PAGE_SIZE * 2 + 1 }, (_, i) => domain(i + 1));
const brief = (...args: Parameters<typeof pickDomains>) => { const { total, page, rows, current } = pickDomains(...args); return [total, page, rows.length, current?.id]; };

it('分页：默认第一页并选中第一个；指定品类时打开它所在的页', () => {
  expect(brief(all, {})).toEqual([31, 1, 15, 'demo-1']);
  expect(brief(all, { page: '2' })).toEqual([31, 2, 15, 'demo-16']);
  expect(brief(all, { id: 'demo-31' })).toEqual([31, 3, 1, 'demo-31']);
  expect(brief(all, { id: 'demo-15' })).toEqual([31, 1, 15, 'demo-15']);
});

it('页码不对、超出范围，或品类已经删掉的，退回有内容的页', () => {
  expect(brief(all.slice(0, 30), { page: '3' })).toEqual([30, 2, 15, 'demo-16']);
  for (const page of ['0', '-1', 'x', '1.5']) expect(brief(all, { page }), page).toEqual([31, 1, 15, 'demo-1']);
  expect(brief(all, { id: 'none' })).toEqual([31, 1, 15, 'demo-1']);
  expect(brief([], { page: '2', id: 'none' })).toEqual([0, 1, 0, undefined]);
});

it('按品类或部位的名称、编号查找，不分大小写和全角半角；查不到时没有选中的', () => {
  for (const q of ['虚构品类 31', 'DEMO-31', '部位 31', 'part_31', 'ｐａｒｔ_31']) expect(brief(all, { q }), q).toEqual([1, 1, 1, 'demo-31']);
  expect(brief(all, { q: '.*' })).toEqual([0, 1, 0, undefined]);
});

it('有没有内容：专利、设计知识和采集记录都算', () => {
  const some = [domain(1), domain(2, { removable: false }), domain(3, { slots: [{ id: 'a', name: '甲', families: 0, knowledge: 1, removable: false }] })];
  expect(pickDomains(some, { has: 'yes' }).rows.map((d) => d.id)).toEqual(['demo-2', 'demo-3']);
  expect(pickDomains(some, { has: 'no' }).rows.map((d) => d.id)).toEqual(['demo-1']);
});
