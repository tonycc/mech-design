import { ModelAnswerError } from '@mech-design/server';
import { compareVersions, counterpart, differenceOf, type Version } from '@mech-design/wiki-compiler';
import { describe, expect, it } from 'vitest';

const filler = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${100 + i}.`).join(' ');
const QUOTE = 'The bore of the sleeve 22 is 0.2 mm larger than the pin 7.';
const OWN = `${filler(300, 'Part')} ${QUOTE} ${filler(300, 'Item')}`;
const GERMAN = 'Die Bohrung der Buchse 22 ist 0,02 mm größer als der Stift 7.';
const german = (sentence = GERMAN): Version => ({ country: 'DE', source: 'DE1#description', language: 'de', text: `${filler(300, 'Teil')} ${sentence} Der Spalt ist 1,5 mm und 2,5 mm. ${filler(300, 'Stück')}` });
const one = { statement: '衬套内孔比销大 0.2 mm', conditions: 'UNKNOWN', quotes: [QUOTE] };
const answer = (...versions: object[]) => JSON.stringify({ compared: [{ id: 'K1', versions }] });
function run(version: Version, ...answers: string[]) {
  const prompts: string[] = [];
  const result = compareVersions(async (_, { prompt }) => { prompts.push(prompt); return answers[Math.min(prompts.length, answers.length) - 1]!; }, '示例', { country: 'US', text: OWN }, [version], [one]);
  return result.then((r) => ({ found: r[0], prompts }));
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
    const { found } = await run(german(), answer({ country: 'DE', quote: GERMAN, result: 'same' }));
    expect(found).toMatchObject([{ result: 'different', problem: expect.stringContaining('0,02 mm') }]);
    expect(differenceOf(found!)).toBe('与德国的原文不一致');
  });
  it('数值相同、只是写法不同的不拦', async () => {
    const same = GERMAN.replace('0,02', '0,2');
    const { found } = await run(german(same), answer({ country: 'DE', quote: same, result: 'same' }));
    expect(found).toMatchObject([{ result: 'same', text: same }]);
    expect(differenceOf(found!)).toBeUndefined();
  });
  it('单位不同由模型判断，程序不当作换算错误', async () => {
    const inches = GERMAN.replace('0,02 mm', '0,008 in');
    const { found } = await run(german(inches), answer({ country: 'DE', quote: inches, result: 'same' }));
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
    await expect(run(german(), answer({ country: 'DE', quote: 'Das steht nicht da', result: 'same' }))).rejects.toBeInstanceOf(ModelAnswerError);
    await expect(run(german(), answer({ country: 'DE', quote: GERMAN, result: 'different' }))).rejects.toBeInstanceOf(ModelAnswerError);
  });
});
