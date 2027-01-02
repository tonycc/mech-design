import { quoteSource } from '@mech-design/server';
import { expect, it } from 'vitest';
import { pickTab, placesOf, tabsOf } from '../../packages/web/src/lib/job-tabs.ts';

type Shown = Parameters<typeof tabsOf>[0];
const names = (more: Partial<Shown>) => tabsOf({ kind: 'fetch', patents: [], document: null, extraction: null, related: [1], file: null, ...more }).map((t) => t.name);

it('专利的页签始终是同样四个，没有内容的写 0；上传的多一个原件', () => {
  expect(names({})).toEqual(['各国专利 0', '提炼的设计知识 0', '各步结果', '处理记录 1']);
  expect(names({ kind: 'knowledge', patents: [1, 2], extraction: { conclusions: [1, 2, 3] }, related: [1, 2] })).toEqual(['各国专利 2', '提炼的设计知识 3', '各步结果', '处理记录 2']);
  expect(names({ kind: 'upload', file: {} })).toEqual(['各国专利 0', '提炼的设计知识 0', '各步结果', '处理记录 1', '原件']);
});

it('文档没有各国专利，写摘要的没有结论', () => {
  expect(names({ kind: 'document', document: { conclusions: [1] }, file: {} })).toEqual(['拆出的结论 1', '各步结果', '处理记录 1', '原件']);
  expect(names({ kind: 'summary' })).toEqual(['各国专利 0', '各步结果', '处理记录 1']);
});

it('地址里没有写明，或这种任务没有的页签，打开第一个', () => {
  const tabs = tabsOf({ kind: 'fetch', patents: [], document: null, extraction: null, related: [], file: null });
  expect(pickTab(tabs, 'records')).toBe('records');
  for (const wanted of [undefined, 'original', 'nope', ['records']]) expect(pickTab(tabs, wanted), String(wanted)).toBe('patents');
});

it('出处写明公开号，说明书打开专利，权利要求定位到那一条；相同的只列一次', () => {
  const patents = [{ docId: 'EP1.1', publication: 'EP1B1' }, { docId: 'KR2', publication: 'KR2B1' }];
  const at = (source: string) => ({ where: source.endsWith('#description') ? 'description' : source, source });
  expect(placesOf({ quotes: [at('EP1.1#description'), at('EP1.1#description'), at('KR2#description')] }, patents)).toEqual([{ text: 'EP1B1 说明书', to: '/patent/EP1.1' }, { text: 'KR2B1 说明书', to: '/patent/KR2' }]);
  expect(placesOf({ quotes: [at('EP1.1#3'), at('KR2#1')] }, patents)).toEqual([{ text: 'EP1B1 权利要求 3', to: '/patent/EP1.1/3' }, { text: 'KR2B1 权利要求 1', to: '/patent/KR2/1' }]);
});

it('库里没有的专利、文档和认不准出处的只写文字，不给链接', () => {
  expect(placesOf({ quotes: [{ where: 'US9#2', source: 'US9#2' }, { where: '没有核对上出处', source: null }] }, [])).toEqual([{ text: 'US9 权利要求 2', to: null }, { text: '没有核对上出处', to: null }]);
  expect(placesOf({ quotes: [{ where: '第 3 页' }, { where: '第 3 页' }] }, [])).toEqual([{ text: '第 3 页', to: null }]);
  expect(placesOf({ quotes: [{ where: 'description', source: null }] }, [])).toEqual([{ text: '说明书', to: null }]);
});

it('一条结论有几份说明书来源时，按引文认是哪一件；认不准的不猜', () => {
  const quote = (text: string) => ({ where: 'description', text });
  const record = { sources: ['EP1#description', 'US2#description', 'US8#description'], source_quotes: [{ source: 'EP1#description', text: 'a' }, { source: 'US2#description', text: 'b' }, { source: 'US8#description', text: 'b' }] };
  expect(quoteSource(record, quote('b'), ['EP1', 'US2'])).toBe('US2#description');
  expect(quoteSource(record, quote('a'), ['EP1', 'US2'])).toBe('EP1#description');
  // 别的家族的来源不算，只剩一件时就是它
  expect(quoteSource(record, quote('c'), ['EP1'])).toBe('EP1#description');
  expect(quoteSource(record, quote('c'), ['EP1', 'US2'])).toBeNull();
  expect(quoteSource({}, quote('a'), ['EP1'])).toBeNull();
  expect(quoteSource(record, { where: 'US2#3', text: 'a' }, ['EP1'])).toBe('US2#3');
  expect(quoteSource(record, { where: '没有核对上出处', text: 'a' }, ['EP1'])).toBeNull();
});
