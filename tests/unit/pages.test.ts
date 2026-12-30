import { expect, it } from 'vitest';
import { groupRows, pickPage } from '../../packages/web/src/lib/pages.ts';

const all = Array.from({ length: 45 }, (_, i) => i);
const brief = (...args: Parameters<typeof pickPage<number>>) => { const { page, rows } = pickPage(...args); return [page, rows[0], rows.length]; };

it('没有页码时从第一页开始，指定了要看的那一条就打开它所在的页；写明页码的以页码为准', () => {
  expect(brief(all)).toEqual([1, 0, 20]);
  expect(brief(all, undefined, 19)).toEqual([1, 0, 20]);
  expect(brief(all, undefined, 20)).toEqual([2, 20, 20]);
  expect(brief(all, '1', 20)).toEqual([1, 0, 20]);
  expect(brief(all, '3', -1, 10)).toEqual([3, 20, 10]);
});

it('页码不对或超出范围时退回有内容的页', () => {
  expect(brief(all, '9')).toEqual([3, 40, 5]);
  for (const page of ['0', '-2', 'x', '', 'Infinity']) expect(pickPage(all, page).rows.length, page).toBeGreaterThan(0);
  expect(pickPage([], '4')).toMatchObject({ page: 1, rows: [], total: 0 });
});

it('分页以后按原来的次序分组，一组分在两页时两页都有组名', () => {
  const rows = [...Array.from({ length: 21 }, () => 'a'), 'b'];
  expect(groupRows(pickPage(rows).rows, (r) => r).map((g) => [g.key, g.rows.length])).toEqual([['a', 20]]);
  expect(groupRows(pickPage(rows, '2').rows, (r) => r).map((g) => [g.key, g.rows.length])).toEqual([['a', 1], ['b', 1]]);
});
