import { describe, expect, it } from 'vitest';
import { type ClaimElement, compareStructure, currentWording, groupParts, mergeElement, mergeTerms, type PartName, StructureTerm, type TermVerdict } from '@mech-design/shared';
import { findTerms, type Term } from '../../packages/web/src/lib/terms.ts';

const term = (id: string, name: string, more: Partial<StructureTerm> = {}) => StructureTerm.parse({ id, kind: '零件', name, key: true, candidate: true, ...more });
const names = (list: StructureTerm[]) => list.map((t) => [t.name, ...t.synonyms].join('/'));

describe('归并以后的用语表', () => {
  it('其他名称并进标准名称；描述里的零件名跟着换，换完相同的合成一条', () => {
    const { terms, idOf } = mergeTerms([term('cap', '销帽'), term('lid', '销盖', { same_as: 'cap' }), term('a', '销帽套住销轴', { kind: '连接' }), term('b', '销盖套住销轴', { kind: '连接' }), term('c', '销盖为圆形', { kind: '形状' })]);
    expect(names(terms)).toEqual(['销帽/销盖', '销帽套住销轴/销盖套住销轴', '销帽为圆形/销盖为圆形']);
    expect(['cap', 'lid', 'a', 'b', 'c', 'other'].map(idOf)).toEqual(['cap', 'cap', 'a', 'a', 'c', 'other']);
  });
  it('不从较长的零件名中间换', () => {
    const { terms } = mergeTerms([term('cap', '销帽'), term('lid', '销盖', { same_as: 'cap' }), term('ring', '销盖圈'), term('x', '销盖圈抵住销盖', { kind: '连接' }), term('seat', '销盖座')]);
    expect(names(terms)).toEqual(['销帽/销盖', '销盖圈', '销盖圈抵住销帽/销盖圈抵住销盖', '销盖座']);
    expect(names(mergeTerms([term('cap', '销帽'), term('lid', '销盖', { same_as: 'cap' }), term('y', '销盖座固定', { kind: '连接' }), term('seat', '销盖座')]).terms)[1]).toBe('销盖座固定');
    // 更长的零件名没有登记
    expect(names(mergeTerms([term('cap', '销帽'), term('lid', '销盖', { same_as: 'cap' }), term('z', '销盖板固定在页板上', { kind: '连接' })]).terms)[1]).toBe('销盖板固定在页板上');
  });
  it('人确认过的描述不改名；两条都确认过的不合', () => {
    const { terms } = mergeTerms([term('cap', '销帽'), term('lid', '销盖', { same_as: 'cap' }), term('a', '销帽套住销轴', { kind: '连接', candidate: undefined }), term('b', '销盖套住销轴', { kind: '连接', candidate: undefined })]);
    expect(names(terms)).toEqual(['销帽/销盖', '销帽套住销轴', '销盖套住销轴']);
  });
  it('两个产品各有一个同名的零件：描述只按自己家族的那一个换；分不清的不换、不合并', () => {
    const list = [term('cap', '销帽'), term('lid', '盖', { same_as: 'cap' }), term('cover', '盖'), term('a', '盖套住销轴', { kind: '连接' }), term('b', '盖套住销轴', { kind: '连接' })];
    const families = new Map([['cap', ['F1']], ['lid', ['F1']], ['cover', ['F2']], ['a', ['F1']], ['b', ['F2']]].map(([id, f]) => [id as string, new Set(f as string[])]));
    const { terms, idOf } = mergeTerms(list, families);
    expect(names(terms)).toEqual(['销帽/盖', '盖', '销帽套住销轴/盖套住销轴', '盖套住销轴']);
    expect([idOf('a'), idOf('b')]).toEqual(['a', 'b']);
    expect(names(mergeTerms(list).terms)).toEqual(['销帽/盖', '盖', '盖套住销轴', '盖套住销轴']);
  });
  it('入库无关的专利，别的家族登记的零件名不影响已有的归并', () => {
    const list = [term('cap', '销帽'), term('lid', '销盖', { same_as: 'cap' }), term('a', '销帽与垫片固定', { kind: '连接' }), term('b', '销盖与垫片固定', { kind: '连接' })];
    const families = new Map(['cap', 'lid', 'a', 'b'].map((id) => [id, new Set(['F1'])]));
    const before = mergeTerms(list, families);
    const after = mergeTerms([...list, term('shim', '垫片')], new Map([...families, ['shim', new Set(['F2'])]]));
    expect(names(before.terms)).toEqual(['销帽/销盖', '销帽与垫片固定/销盖与垫片固定']);
    expect(names(after.terms)).toEqual([...names(before.terms), '垫片']);
    expect(after.idOf('b')).toBe('a');
  });
  it('没有归并过的原样返回', () => {
    const list = [term('cap', '销帽')];
    expect(mergeTerms(list).terms).toBe(list);
  });
});

const element = (terms: string[], doubts: string[] = []): ClaimElement => ({ id: 'F1', source_clause_quote: 'a cap', feature: '销帽', structure_terms: terms, ...(doubts.length ? { term_doubts: doubts.map((t) => ({ term: t, problem: '不准' })) } : {}) });
it('技术特征换成标准名称，复核的疑问跟着换、不丢掉', () => {
  const idOf = (id: string) => (id === 'lid' ? 'cap' : id);
  expect(mergeElement(element(['lid', 'cap', 'pin'], ['lid']), idOf)).toMatchObject({ structure_terms: ['cap', 'pin'], term_doubts: [{ term: 'cap', problem: '不准' }] });
});
it('疑问还在的用语不能据以得出缺少技术特征', () => {
  const compare = (e: ClaimElement, t: StructureTerm) => compareStructure({ structureTerms: { cap: 'no' }, equivalenceRisk: null }, { parseState: 'elements_done', claims: [{ claimNo: 1, kind: 'independent', elements: [e] }] }, [t]).verdict;
  const sure = term('cap', '销帽', { candidate: undefined });
  expect([compare(element(['cap']), sure), compare(element(['cap'], ['cap']), sure)]).toEqual(['missing', 'depends']);
});

const part = (id: string, patents: string[], more: Partial<PartName> = {}): PartName => ({ id, name: id, group: id, confirmed: false, patents, families: [...new Set(patents.map((p) => p.split('-')[0]!))], ...more });
const judged = (...same: string[]) => (a: string, b: string): TermVerdict => (same.includes(`${a}${b}`) || same.includes(`${b}${a}`) ? 'same' : 'different');
describe('分组', () => {
  it('甲与乙、乙与丙相同，甲与丙不同：不连成一组，先归同一家族的', () => {
    expect([...groupParts([part('甲', ['F1-US']), part('乙', ['F2-US', 'F2-KR']), part('丙', ['F2-JP'])], judged('甲乙', '乙丙'))]).toEqual([['丙', '乙']]);
  });
  it('两两都相同的归成一组，标准名称取专利最多的', () => {
    expect([...groupParts([part('甲', ['F1-US']), part('乙', ['F1-KR', 'F2-KR']), part('丙', ['F1-JP'])], judged('甲乙', '乙丙', '甲丙'))]).toEqual([['甲', '乙'], ['丙', '乙']]);
  });
  it('确认过的作标准名称；两个都确认过的不归并', () => {
    expect([...groupParts([part('甲', ['F1-US'], { confirmed: true }), part('乙', ['F1-KR', 'F1-JP'])], judged('甲乙'))]).toEqual([['乙', '甲']]);
    expect(groupParts([part('甲', ['F1-US'], { confirmed: true }), part('乙', ['F1-KR'], { confirmed: true })], judged('甲乙')).size).toBe(0);
  });
  it('定下的标准名称不随件数变', () => {
    expect([...groupParts([part('甲', ['F1-US']), part('乙', ['F1-KR'], { group: '甲' }), part('丙', ['F1-JP', 'F2-JP'])], judged('甲乙', '乙丙', '甲丙'))]).toEqual([['丙', '甲']]);
  });
  it('同一件专利里同时出现的排在最后', () => {
    expect([...groupParts([part('甲', ['F1-US']), part('乙', ['F1-US']), part('丙', ['F2-US'])], judged('甲乙', '乙丙'))]).toEqual([['丙', '乙']]);
  });
  it('件数相同时，几组的标准名称取一致的叫法', () => {
    expect([...groupParts([part('盖第一部分', ['F1-KR']), part('帽第一部分', ['F1-US']), part('帽', ['F1-US', 'F2-US']), part('盖', ['F1-KR'])], judged('盖第一部分帽第一部分', '帽盖'))]).toEqual([['盖', '帽'], ['盖第一部分', '帽第一部分']]);
  });
});

it('标准用语页按名称、专利号和文档查找', () => {
  const row = (id: string, more: Partial<Term>): Term => ({ id, name: id, names: [], merged: [], patents: [], documents: [], ...more });
  const list = [row('销帽', { names: ['销盖'], patents: [{ docId: 'KR1020900000002', claimNo: 1, publication: 'KR900000002B1' }] }), row('油杯', { documents: [{ recordId: 'DK-1', label: 'REF-1 第 1 页' }] })];
  const found = (x: Parameters<typeof findTerms>[1]) => findTerms(list, x).map((t) => t.name);
  expect([found({}), found({ q: '销盖' }), found({ q: 'kr9000' }), found({ q: 'ref-1' }), found({ q: '查不到' })]).toEqual([['销帽', '油杯'], ['销帽'], ['销帽'], ['油杯'], []]);
});
it('以前存下的说法，显示时不写候选', () => {
  expect(currentWording('韩国权利要求 1 用到的候选用语还没有确定含义，不能判断')).toBe('韩国权利要求 1 用到的名称还没有人确认过，不能判断');
});
