import { ModelAnswerError } from '@mech-design/server';
import { type Compared, compareVersions, counterpart, differenceOf, otherNumbers, type Version, versionsOf } from '@mech-design/wiki-compiler';
import { describe, expect, it } from 'vitest';

const filler = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${100 + i}.`).join(' ');
const QUOTE = 'The bore of the sleeve 22 is 0.2 mm larger than the pin 7.';
const OWN = `${filler(300, 'Part')} ${QUOTE} ${filler(300, 'Item')}`;
const GERMAN = 'Die Bohrung der Buchse 22 ist 0,02 mm größer als der Stift 7.';
const german = (sentence = GERMAN): Version => ({ country: 'DE', source: 'DE1#description', language: 'de', text: `${filler(300, 'Teil')} ${sentence} Der Spalt ist 1,5 mm und 2,5 mm. ${filler(300, 'Stück')}` });
const one = { statement: '衬套内孔比销大 0.2 mm', conditions: 'UNKNOWN', quotes: [QUOTE] };
const answer = (...versions: object[]) => JSON.stringify({ compared: [{ id: 'K1', versions }] });
function run(version: Version, ...answers: string[]) { return ask(one, version, ...answers); }
function ask(conclusion: Compared, version: Version, ...answers: string[]) {
  const prompts: string[] = [];
  const result = compareVersions(async (_, { prompt }) => { prompts.push(prompt); return answers[Math.min(prompts.length, answers.length) - 1]!; }, '示例', { country: 'US', text: OWN }, [version], [conclusion]);
  return result.then((r) => ({ found: r[0]!.versions, all: r[0]!, prompts }));
}

describe('对应的段落', () => {
  it('按附图标号和前后位置找到同一处，不把全文交给模型', () => {
    const { text } = german();
    const [from, to] = counterpart(QUOTE, OWN, text);
    expect(text.slice(from, to)).toContain(GERMAN);
    expect(to - from).toBeLessThan(text.length / 3);
  });
  it('没有任何标号的，按前后位置取', () => {
    const [own, other] = ['a', 'b'].map((c) => `${`${c} `.repeat(3000)}|${`${c} `.repeat(3000)}`) as [string, string];
    const [from, to] = counterpart('|', own, other);
    expect(from <= other.indexOf('|') && to > other.indexOf('|')).toBe(true);
  });
});

describe('与另一国对照', () => {
  it('小数逗号的数值不同，模型说一致也拦下', async () => {
    const { found, all } = await run(german(), answer({ country: 'DE', quotes: [GERMAN], result: 'same' }));
    expect(found).toMatchObject([{ result: 'different', problem: expect.stringContaining('0,02 mm') }]);
    expect(differenceOf(all)).toBe('与德国的原文不一致');
  });
  it('数值相同、只是写法不同的不拦', async () => {
    const same = GERMAN.replace('0,02', '0,2');
    const { found, all } = await run(german(same), answer({ country: 'DE', quotes: [same], result: 'same' }));
    expect(found).toMatchObject([{ result: 'same', quotes: [same] }]);
    expect(differenceOf(all)).toBeUndefined();
  });
  it('单位不同由模型判断，程序不当作换算错误', async () => {
    const inches = GERMAN.replace('0,02 mm', '0,008 inch');
    const { found } = await run(german(inches), answer({ country: 'DE', quotes: [inches], result: 'same' }));
    expect(found).toMatchObject([{ result: 'same' }]);
  });
  it('说没有写到的，换宽一些的段落再找一次', async () => {
    const { found, prompts } = await run(german(), answer({ country: 'DE', result: 'absent' }));
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.length).toBeGreaterThan(prompts[0]!.length);
    expect(found).toMatchObject([{ result: 'absent' }]);
  });
  it('漏答、摘抄不是原文、说不同却不写哪里不同的，都不算结果', async () => {
    await expect(run(german(), answer())).rejects.toBeInstanceOf(ModelAnswerError);
    await expect(run(german(), answer({ country: 'DE', quotes: ['Das steht nicht da'], result: 'same' }))).rejects.toBeInstanceOf(ModelAnswerError);
    await expect(run(german(), answer({ country: 'DE', quotes: [GERMAN], result: 'different' }))).rejects.toBeInstanceOf(ModelAnswerError);
  });
  it('两处引文各有一个数值的，分段摘抄后不误拦', async () => {
    const other = 'Die Buchse 22 ist 5 mm lang.';
    const { found } = await ask({ ...one, statement: '衬套长 5 mm，内孔比销大 0.2 mm' }, german(`${other} ${filler(5, 'Teil')} ${GERMAN.replace('0,02', '0,2')}`), answer({ country: 'DE', quotes: [other, GERMAN.replace('0,02', '0,2')], result: 'same' }));
    expect(found).toMatchObject([{ result: 'same', quotes: [other, expect.any(String)] }]);
  });
  it('把数值从中间截断的要求重抄', async () => {
    const long = GERMAN.replace('0,02', '10,2');
    const { found, prompts } = await run(german(long), answer({ country: 'DE', quotes: [long.slice(long.indexOf('0,2'))], result: 'same' }), answer({ country: 'DE', quotes: [long], result: 'same' }));
    expect(prompts[1]).toContain('截断');
    expect(found).toMatchObject([{ result: 'different', problem: expect.stringContaining('10,2 mm') }]);
  });
  it('没有抄到数值的先要求补抄，仍没有的拦下', async () => {
    const { found, prompts } = await run(german('Die Buchse 22 ist größer als der Stift 7.'), answer({ country: 'DE', quotes: ['Die Buchse 22 ist größer als der Stift 7.'], result: 'same' }));
    expect(prompts).toHaveLength(2);
    expect(found).toMatchObject([{ result: 'different', problem: '没有写出 0.2 mm' }]);
  });
  it('对应措施里的数值也比较', async () => {
    const { found } = await ask({ ...one, statement: '销会磨损', measure: '间隙不小于 0.2 mm' }, german(), answer({ country: 'DE', quotes: [GERMAN], result: 'same' }));
    expect(found).toMatchObject([{ result: 'different' }]);
  });
  it('没有单位的数、写法分不清的数', () => {
    const v = { text: 'Das Verhältnis ist 15.', language: 'de' };
    expect(otherNumbers('传动比取 1.5', ['Das Verhältnis ist 15.'], v)).toEqual({ mine: '1.5', other: '15' });
    expect(otherNumbers('载荷 1234 N', ['Die Last ist 1.234 N.'], v)).toBeUndefined();
    expect(otherNumbers('用 3 个螺钉', ['drei Schrauben'], v)).toBeUndefined();
    expect(otherNumbers('用 7075-T6 制成', ['aus 7050-T6'], v)).toEqual({ mine: '7075-T6', other: '7050-T6' });
    for (const same of ['aus 7075–T6', 'aus 7075 T6']) expect(otherNumbers('用 7075-T6 制成', [same], v)).toBeUndefined();
  });
});

describe('拿哪几件来对照', () => {
  const patent = (id: string, country: string, description: string, more: object = {}) => ({ record: { doc_id: id, country, publications: [`${id}B1`], patent_right_type: 'invention', text_language: 'en' }, text: { description, ...more } });
  const family = (...patents: ReturnType<typeof patent>[]) => ({ record: { members: patents.map((p) => p.record.doc_id) }, patents }) as unknown as Parameters<typeof versionsOf>[0];
  it('每国一件，先取完整的；同一国的、内容相同的不取；只有不全的注明', async () => {
    const own = patent('US1', 'US', 'a');
    const found = versionsOf(family(own, patent('US2', 'US', 'b'), patent('KR1', 'KR', 'c', { description_incomplete: true }), patent('KR2', 'KR', 'd'), patent('EP1', 'EP', 'a '), patent('JP1', 'JP', 'e', { description_incomplete: true })), own as never);
    expect(found.map((v) => [v.source, v.incomplete])).toEqual([['KR2#description', undefined], ['JP1#description', true]]);
    const partial = await run({ ...german(), incomplete: true }, answer({ country: 'DE', result: 'absent' }));
    expect(partial.found).toMatchObject([{ result: 'absent', problem: expect.stringContaining('没有取全') }]);
  });
});
