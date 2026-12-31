import { expect, it } from 'vitest';
import { pickTab, placesOf, tabsOf } from '../../packages/web/src/lib/job-tabs.ts';

type Shown = Parameters<typeof tabsOf>[0];
const names = (more: Partial<Shown>) => tabsOf({ kind: 'fetch', patents: [], document: null, extraction: null, related: [1], file: null, ...more }).map((t) => t.name);

it('专利的页签始终是同样四个，没有内容的写 0；上传的多一个原件', () => {
  expect(names({})).toEqual(['各国专利 0', '提炼的设计知识 0', '各步结果', '处理记录 1']);
  expect(names({ kind: 'knowledge', patents: [1, 2], extraction: { conclusions: [1, 2, 3] }, related: [1, 2] })).toEqual(['各国专利 2', '提炼的设计知识 3', '各步结果', '处理记录 2']);
  expect(names({ kind: 'upload', file: {} })).toEqual(['各国专利 0', '提炼的设计知识 0', '各步结果', '处理记录 1', '原件']);
});

it('文档没有各国专利，补标部位的也没有结论', () => {
  expect(names({ kind: 'document', document: { conclusions: [1] }, file: {} })).toEqual(['拆出的结论 1', '各步结果', '处理记录 1', '原件']);
  expect(names({ kind: 'label' })).toEqual(['各步结果', '处理记录 1']);
});

it('地址里没有写明，或这种任务没有的页签，打开第一个', () => {
  const tabs = tabsOf({ kind: 'fetch', patents: [], document: null, extraction: null, related: [], file: null });
  expect(pickTab(tabs, 'records')).toBe('records');
  for (const wanted of [undefined, 'original', 'nope', ['records']]) expect(pickTab(tabs, wanted), String(wanted)).toBe('patents');
});

it('出处写明公开号，说明书打开专利，权利要求定位到那一条；没有引用到的不列', () => {
  const patents = [{ docId: 'EP1.1', publication: 'EP1B1' }, { docId: 'KR2', publication: 'KR2B1' }];
  expect(placesOf({ sources: ['EP1.1#description'], quotes: [{ where: 'description' }, { where: 'description' }] }, patents)).toEqual([{ text: 'EP1B1 说明书', to: '/patent/EP1.1' }]);
  expect(placesOf({ sources: ['EP1.1#1', 'EP1.1#3', 'KR2#1'], quotes: [{ where: 'EP1.1#3' }, { where: 'KR2#1' }] }, patents)).toEqual([
    { text: 'EP1B1 权利要求 3', to: '/patent/EP1.1/3' }, { text: 'KR2B1 权利要求 1', to: '/patent/KR2/1' },
  ]);
});

it('库里没有的专利、文档和没有核对上出处的只写文字，不给链接', () => {
  expect(placesOf({ sources: ['US9#2'], quotes: [{ where: 'US9#2' }, { where: '没有核对上出处' }] }, [])).toEqual([{ text: 'US9 权利要求 2', to: null }, { text: '没有核对上出处', to: null }]);
  expect(placesOf({ quotes: [{ where: '第 3 页' }, { where: '第 3 页' }] }, [])).toEqual([{ text: '第 3 页', to: null }]);
  expect(placesOf({ quotes: [{ where: 'description' }] }, [])).toEqual([{ text: '说明书', to: null }]);
});
