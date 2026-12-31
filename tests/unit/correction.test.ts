import { describe, expect, it } from 'vitest';
import type { KnowledgeRecord } from '@mech-design/shared';
import { conflictingValue, mismatchedValues, readLibrary } from '@mech-design/wiki-compiler';
import { applyChanges } from '../../packages/wiki-compiler/src/build-library.ts';
import { corrected, setKnowledge } from '../../packages/wiki-compiler/src/correct-knowledge.ts';
import { DEMO } from '../library.ts';

describe('带数值的知识，结论不能与数值矛盾', () => {
  const clearance = { statement: '销轴与孔的间隙为 0.05 mm，销径 8 mm', value: 0.05, unit: 'mm' as const };
  it.each([
    ['改成别的数', '销轴与孔的间隙为 0.08 mm，销径 8 mm', '0.08 mm'],
    ['换了单位', '销轴与孔的间隙为 0.05 um，销径 8 mm', '0.05 um'],
    ['换成同单位的中文写法', '间隙为 0.08毫米', '0.08毫米'],
    ['全角数字', '间隙为 ０．０８ｍｍ', '0.08mm'],
    ['数后紧跟文字', '间隙不超过0.08mm时可用', '0.08mm'],
    ['负数', '间隙为 -0.05 mm', '-0.05 mm'],
    ['区间的一端没写单位', '间隙为 0.05–0.1 mm', '0.05'],
    ['区间的另一端不同', '间隙为 0.05 mm–0.1 mm', '0.1 mm'],
    ['漏写单位', '间隙为 0.05', '0.05'],
    ['换成别的单位', '间隙为 80 um', '80 um'],
    ['写了不认识的单位', '间隙为 0.05 mil', '0.05 mil'],
    ['写成单位长度上的数', '间隙为 0.05 mm/m', '0.05 mm/m'],
    ['省略小数点前的 0', '间隙为 .08 mm', '.08 mm'],
    ['紧跟在字母后', '间隙 D0.08 mm', '0.08 mm'],
    ['增加其他单位的数', '20 N 载荷下，间隙为 0.05 mm', '20 N'],
    ['带千位分隔', '间隙为 1,200 mm', '1,200 mm'],
  ])('%s时拒绝', (_name, corrected, conflict) => {
    expect(conflictingValue(clearance, corrected)).toBe(conflict);
  });
  it.each([
    ['不动数字', '销轴与销孔的单边间隙为 0.05 mm，销径 8 mm'],
    ['换一种写法', '间隙为 0.050mm'],
    ['结论里不再写数', '销轴与孔的间隙'],
    ['每次、每齿和相乘的尺寸', '间隙 0.05 mm × 宽，每次 0.05 毫米每次，0.05 mm per tooth'],
    ['增加序号', '第1轴承、第 12 级处的间隙为 0.05 mm'],
    ['删掉其中一个数', '销径 8 mm'],
  ])('%s时可以保存', (_name, corrected) => {
    expect(conflictingValue(clearance, corrected)).toBeUndefined();
  });
  it('原来没有写数的，也不能写进别的数', () => {
    for (const [corrected, conflict] of [['间隙为 80 um', '80 um'], ['间隙为 0.05–0.1 mm', '0.05'], ['间隙为 0.05', '0.05'], ['间隙为 0.05 mm', undefined]] as const) {
      expect(conflictingValue({ ...clearance, statement: '销轴与孔的间隙' }, corrected)).toBe(conflict);
    }
  });
  it('原来写错、改成与数值一致的可以保存；没有数值的不查', () => {
    expect(conflictingValue({ ...clearance, statement: '间隙为 0.08 mm' }, '间隙为 0.05 mm')).toBeUndefined();
    expect(conflictingValue({ statement: '间隙为 0.08 mm' }, '间隙为 0.1 mm')).toBeUndefined();
  });
  it('只把单位换成通用写法的可以保存，换算过或截掉一半的拒绝', () => {
    const spring = { statement: '弹簧力为 0.3 newtons，加速度为 300 m/s/s，用时 0.0016 seconds', value: 300, unit: 'm/s2' as const };
    expect(conflictingValue(spring, '弹簧力为 0.3 N，加速度为 300 m/s2，用时 0.0016 s')).toBeUndefined();
    expect(conflictingValue(spring, '弹簧力为 300 mN')).toBe('300 mN');
    expect(conflictingValue({ statement: '力矩为 5 newton-meters' }, '力为 5 N')).toBeUndefined();
    expect(conflictingValue({ statement: '力矩为 5 newton-meters', value: 5, unit: 'N·m' }, '力为 5 N')).toBe('5 N');
    for (const [written, half] of [['5 牛顿每米', '5 N'], ['5 千牛每米', '5 kN'], ['5 帕秒', '5 Pa'], ['5 千瓦时', '5 kW'], ['5 转每分钟每秒', '5 rpm'], ['5 newton-millimeters', '5 N'], ['5 kilowatt-hours', '5 kW'], ['5 newton.meter', '5 N'], ['5 kilograms of force', '5 kg']] as const) {
      expect([written, conflictingValue({ statement: `取 ${written}`, value: 1, unit: '1' }, `取 ${half}`)]).toEqual([written, half]);
    }
  });
  it('没有单位的数值', () => {
    const ratio = { statement: '摩擦系数为 0.1', value: 0.1, unit: '1' as const };
    expect(conflictingValue(ratio, '摩擦系数为 0.2')).toBe('0.2');
    expect(conflictingValue(ratio, '摩擦系数为 0.1 mm')).toBe('0.1 mm');
    expect(conflictingValue(ratio, '干摩擦系数为 0.1')).toBeUndefined();
  });
});

it('硬度的标度写在前面或后面都认得，换了数或标度的拒绝', () => {
  const hard = { statement: '销轴表面硬度不低于 58 HRC', value: 58, unit: 'HRC' as const };
  for (const same of ['销轴表面须达到 HRC58', '销轴表面 HRC≥58', '销轴表面58HRC以上', '销轴表面 HRC58度']) expect(conflictingValue(hard, same)).toBeUndefined();
  for (const [other, conflict] of [['表面为 HRC62', 'HRC62'], ['表面为 HRC58~62', '62'], ['表面为 58 HV', '58 HV'], ['表面为 58', '58']] as const) expect(conflictingValue(hard, other)).toBe(conflict);
  expect(mismatchedValues('销轴取 62 HRc', 58, 'HRC')).toEqual(['62 HRc']);
  expect(mismatchedValues('按 HB 5800-1999 和 HB 231-76 检验，页板测 3 次', 220, 'HB')).toEqual([]);
});

describe('结论里同单位的数至少有一个等于数值', () => {
  it.each([
    ['写了同单位的别的数', '间隙不超过 0.08 mm', 0.05, 'mm', ['0.08 mm']],
    ['单位写成中文', '间隙为 0.08毫米，销径 8 毫米', 0.05, 'mm', ['0.08毫米', '8 毫米']],
    ['有一个相同', '间隙为 0.05 mm，销径 8 mm', 0.05, 'mm', []],
    ['只有别的单位', '20 N 载荷下间隙合格', 0.05, 'mm', []],
    ['没有写数', '间隙要小', 0.05, 'mm', []],
    ['没有单位的数', '摩擦系数为 0.2', 0.1, '1', ['0.2']],
  ] as const)('%s', (_name, statement, value, unit, wrong) => {
    expect(mismatchedValues(statement, value, unit)).toEqual(wrong);
  });
});

describe('更正只改这一条', () => {
  const library = readLibrary(DEMO);
  const [first, second] = library.knowledge.map((k) => k.record) as [KnowledgeRecord, KnowledgeRecord];
  const after = (record: KnowledgeRecord) => applyChanges(library, setKnowledge(library, 'demo-hinge', record));
  it('其他记录、各栏的先后都不变，以前的核对作废', () => {
    const signed = { ...first, reviewed_by: '甲', reviewed_on: '2026-12-01', reviewed_hash: '0123456789ab' };
    const next = after(corrected(signed, { statement: '新"结论"\n第二行', conditions: '新条件: #1' }));
    const found = next.knowledge.find((k) => k.record.record_id === first.record_id)!.record;
    expect(found).toEqual({ ...first, statement: '新"结论"\n第二行', conditions: '新条件: #1', reviewed_by: null });
    expect(Object.keys(found)).toEqual(Object.keys(first));
    for (const [key, record] of library.records) if (key !== `knowledge/${first.record_id}`) expect(next.records.get(key)).toEqual(record);
    expect(next.records.size).toBe(library.records.size);
  });
  it('没有的加上；内容相同的不算改动', () => {
    expect(after({ ...second, record_id: 'DK-DEMO-009' }).knowledge).toHaveLength(library.knowledge.length + 1);
    expect(setKnowledge(library, 'demo-hinge', structuredClone(second)).size).toBe(0);
  });
});
