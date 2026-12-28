import { describe, expect, it } from 'vitest';
import { conflictingValue, editKnowledge, mismatchedValues } from '@mech-design/wiki-compiler';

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

describe('更正只改那几处文字', () => {
  const FILE = `# 开头的注释
knowledge:
  - record_id: "A"
    statement: "旧结论"   # 结论的注释
    conditions: 旧条件
    sources: ["X#1", "Y#2"]
    reviewed_by: "甲"     # 核对人
  - {record_id: B, statement: '旧结论', conditions: "旧条件", reviewed_by: null}
  - record_id: C
    statement: |
      第一行
      第二行
    conditions: >-
      折行
      书写
    reviewed_by: null
`;
  it('注释、引号外的空白和其他记录都不变', () => {
    expect(editKnowledge(FILE, 'A', { statement: '新"结论"', conditions: '新条件: #1', reviewed_by: null })).toBe(
      FILE.replace('"旧结论"   #', '"新\\"结论\\""   #').replace('conditions: 旧条件', 'conditions: "新条件: #1"').replace('"甲"  ', 'null  '),
    );
  });
  it('核对日期跟着核对人：没有的写在后面，已有的改掉，清除时整行去掉', () => {
    const signed = { reviewed_by: '乙', reviewed_on: '2026-12-01' };
    const withA = FILE.replace('"甲"     # 核对人', '"乙"     # 核对人\n    reviewed_on: "2026-12-01"');
    expect(editKnowledge(FILE, 'A', signed)).toBe(withA);
    expect(editKnowledge(withA, 'A', { reviewed_on: '2026-12-02' })).toBe(withA.replace('12-01', '12-02'));
    expect(editKnowledge(withA, 'A', { reviewed_by: null, reviewed_on: null })).toBe(FILE.replace('"甲"', 'null'));
    // 原来就没有日期的，照常清除核对人
    expect(editKnowledge(FILE, 'A', { reviewed_by: null, reviewed_on: null })).toBe(FILE.replace('"甲"', 'null'));
    // 写在一行里的，和文件末尾没有换行的
    const withB = FILE.replace("reviewed_by: null}", 'reviewed_by: "乙", reviewed_on: "2026-12-01"}');
    expect(editKnowledge(FILE, 'B', signed)).toBe(withB);
    expect(editKnowledge(withB, 'B', { reviewed_by: null, reviewed_on: null })).toBe(FILE);
    // 校验值同样处理，三行一起写、一起去掉
    const all = { ...signed, reviewed_hash: '0123456789ab' };
    const withHash = withA.replace('"2026-12-01"', '"2026-12-01"\n    reviewed_hash: "0123456789ab"');
    expect(editKnowledge(FILE, 'A', all)).toBe(withHash);
    expect(editKnowledge(FILE, 'B', all)).toBe(withB.replace('"2026-12-01"', '"2026-12-01", reviewed_hash: "0123456789ab"'));
    const cleared = { reviewed_by: null, reviewed_on: null, reviewed_hash: null };
    expect(editKnowledge(withHash, 'A', cleared)).toBe(FILE.replace('"甲"', 'null'));
    expect(editKnowledge(editKnowledge(FILE, 'B', all), 'B', cleared)).toBe(FILE);
    expect(editKnowledge(FILE.trimEnd(), 'C', signed)).toBe(`${FILE.trimEnd().replace(/null$/, '"乙"')}\n    reviewed_on: "2026-12-01"`);
  });
  it('写在一行里的、分行书写的都能改', () => {
    expect(editKnowledge(FILE, 'B', { statement: '新' })).toBe(FILE.replace("'旧结论'", '"新"'));
    expect(editKnowledge(FILE, 'C', { statement: '新\n结论', conditions: '新条件' })).toBe(
      FILE.replace('|\n      第一行\n      第二行\n', '"新\\n结论"\n').replace('>-\n      折行\n      书写\n', '"新条件"\n'),
    );
  });
  it('会连带改到别的记录，或找不到时，拒绝', () => {
    const shared = 'knowledge:\n  - {record_id: A, statement: &s "旧", conditions: c, reviewed_by: null}\n  - {record_id: B, statement: *s, conditions: c, reviewed_by: null}\n';
    expect(() => editKnowledge(shared, 'A', { statement: '新' })).toThrow('不能自动更正');
    expect(() => editKnowledge(shared, 'B', { statement: '新' })).toThrow('不能自动更正');
    expect(() => editKnowledge(shared, 'Z', { statement: '新' })).toThrow('不能自动更正');
  });
});
