import { ModelAnswerError } from '@mech-design/server';
import { type ConclusionDraft, ConclusionEdit, taskOf } from '@mech-design/shared';
import { suggestKind, tidy, writeWordings } from '@mech-design/wiki-compiler';
import { describe, expect, it } from 'vitest';
import { boundTo, citingWords, nextOf, type Pending, sidesOf } from '../../packages/web/src/lib/pending.ts';

describe('建议权利要求的类型', () => {
  const HINGE = 'A hinge, comprising: two leaves and a pin.';
  it.each([
    ['The hinge recited in claim 1, wherein the pin is steel.', [HINGE], 'dependent'],
    ['The door hinge of claim 4, wherein the pin is steel.', ['The door hinge assembly of claim 3, wherein the leaves are steel.'], 'dependent'],
    ['The hinge according to claim 1 , further comprising a cap.', ['A hinge a holds a door, the hinge comprising: a pin.'], 'dependent'],
    ['一种柜门，具备权利要求1或2所述的铰链。', ['一种铰链，包括销轴。'], 'cross_reference'],
    ['枠と、 請求項１ 又は２ に記載の蝶番機構と、 を備えた扉。', ['蝶番機構であって、軸を有する蝶番機構。', '軸は鋼である、請求項 １ に記載の蝶番機構。'], 'cross_reference'],
    ['(Cancelled)', [], 'deleted'],
    // 说不准的不建议
    ['The assembly of claim 3, wherein the leaves are steel.', ['A hinge according to claim 1.'], undefined],
    ['The hinges of claim 1, wherein the pin is steel.', [HINGE], undefined],
    ['The door comprising the hinge of claim 1.', [HINGE], undefined],
    ['The hinge of claim 9.', [], undefined],
    ['所述铰链具有油槽，见权利要求1。', ['一种铰链，包括销轴。'], undefined],
    ['一种铰链，具有油槽，包括权利要求1所述的销轴。', ['一种铰链，包括销轴。'], undefined],
    ['如权利要求1所述的铰链，具有油槽。', ['一种铰链，包括销轴。'], undefined],
  ] as const)('%s', (text, cited, kind) => { expect(suggestKind(text, cited)).toBe(kind); });
  it('标出提到别的权利要求的那几个字', () => {
    expect(citingWords('The hinge recited in claim 1, wherein')).toEqual(['The hinge recited in claim 1']);
    expect(citingWords('枠と、請求項１ 又は２ に記載の蝶番')).toEqual(['請求項１ ']);
    expect(citingWords('(Cancelled)')).toEqual([]);
  });
});

describe('改写法', () => {
  const record = (statement: string, unit?: string) => ({ kind: 'mechanism' as const, statement, conditions: '无', credibility: '虚构示例', ...(unit ? { unit, value: 1, metric: '示例' } : {}) });
  it('除得尽的分数写成小数，单位换成表里的写法', () => {
    expect(tidy('结论里的“1/2 at^2”写法不清（是分数）', record('按 s=ut+1/2 at^2 计算'))).toMatchObject({ statement: '按 s=ut+0.5 at^2 计算', changes: [['1/2', '0.5']], done: true });
    expect(tidy('单位 m/s/s 不在允许的单位表内', record('加速度为 200 m/s/s', 'm/s/s'))).toMatchObject({ statement: '加速度为 200 m/s2', unit: 'm/s2', changes: [['m/s/s', 'm/s2']], done: true });
    expect(tidy('单位 mph 不在允许的单位表内', record('在 25 mph 时'))).toMatchObject({ statement: '在 25 mph 时', changes: [], done: true });
  });
  it('带整数的分数合成一个小数；前面连着别的数字、分不清的不改', () => {
    const reason = '结论里的“1/2 mm”写法不清（是分数）';
    expect(tidy(reason, record('深 1 1/2 mm'))).toMatchObject({ statement: '深 1.5 mm', changes: [['1 1/2', '1.5']], done: true });
    for (const text of ['深 1-1/2 mm', '深 2.5 1/2 mm']) expect(tidy(reason, record(text)), text).toMatchObject({ statement: text, done: false });
  });
  it('对应措施里的也改', () => {
    const failure = (measure: string) => ({ ...record('缺油时磨损'), kind: 'failure_mode' as const, required_measure: measure });
    expect(tidy('对应措施里的“1/2 mm”写法不清（是分数）', failure('油槽深 1/2 mm'))).toMatchObject({ requiredMeasure: '油槽深 0.5 mm', changes: [['1/2', '0.5']], done: true });
    expect(tidy('对应措施里的“1/3 mm”写法不清（是分数）', failure('油槽深 1/3 mm')).done).toBe(false);
  });
  it('除不尽的分数和表里没有的单位改不了，交给人看整条', () => {
    expect(tidy('结论里的“1/3 mm”写法不清（是分数）', record('厚 1/3 mm'))).toMatchObject({ statement: '厚 1/3 mm', done: false });
    expect(tidy('单位 psi 不在允许的单位表内', record('压力为 20 psi', 'psi')).done).toBe(false);
  });
});

describe('要人做哪一件事', () => {
  const all = { related: false, versions: true, twin: true, tidied: true };
  it.each([
    ['与中国的原文不一致', 'versions'],
    ['可能与另一条结论重复，出自同一处原文：甲；乙', 'repeat'],
    ['复核认为与 DK-MAN-001 意思相同，没有自动合并：甲；乙', 'repeat'],
    ['结论里的“1/2 at^2”写法不清（是分数），小数用小数点，不分节，乘方写成 10^5；适用条件里的“1/2 at^2”写法不清（是分数），小数用小数点，不分节，乘方写成 10^5', 'writing'],
    ['单位 m/s/s、mph 不在允许的单位表内', 'writing'],
    ['这是失效模式，却没有写明部位；处理时只能按机理收录', 'slot'],
    ['这是失效模式，却没有写明部位', 'slot'],
    ['有数值没有单位：数值里的 5', 'unit'],
    // 有别的原因的，和认不出的，都核对整条
    ['没有与新加坡的原文对照：模型没有给出能用的结果', 'check'],
    ['与中国的原文不一致；没有与新加坡的原文对照：模型没有给出能用的结果', 'check'],
    ['原文的数值写法分不清：“2 221 191”分不清是一个数还是几个数', 'check'],
    ['这是失效模式，却没有写明部位；原文没有写明对应措施，失效模式不能发布', 'check'],
    ['有数值没有单位：数值里的 5；与中国的原文不一致', 'check'],
    ['来源已变，DK-MAN-001 有人改过或有待发布的改动，没有自动更新', 'check'],
    ['可能与另一条结论重复，出自同一处原文：甲。相关的旧结论：不收录的一条，乙', 'check'],
    ['以后新加的原因', 'check'],
  ] as const)('%s', (reason, task) => { expect(taskOf(reason, all)).toBe(task); });
  it('缺少对照内容的、与已发布的一条有关的，核对整条', () => {
    expect(taskOf('与中国的原文不一致', { ...all, versions: false })).toBe('check');
    expect(taskOf('可能与另一条结论重复，出自同一处原文：甲', { ...all, twin: false })).toBe('check');
    expect(taskOf('单位 psi 不在允许的单位表内', { ...all, tidied: false })).toBe('check');
    expect(taskOf('与中国的原文不一致', { ...all, related: true })).toBe('check');
  });
});

const draft: ConclusionDraft = {
  domain: 'demo-hinge', quote: { text: 'The slot 5 is 2 mm wide.', where: '说明书', language: 'en' },
  record: { kind: 'mechanism', statement: '槽 5 宽 2 mm', conditions: 'UNKNOWN（原文没有写明适用条件）', credibility: '虚构示例', sources: ['US1#description'] },
  versions: { source: 'US1#description', others: [
    { source: 'JP1#description', country: 'JP', language: 'ja', result: 'different', quotes: ['溝５の幅は 3 mm である。'], problem: '日本写的是 3 mm' },
    { source: 'KR1#description', country: 'KR', language: 'ko', result: 'different', quotes: ['홈 5의 폭은 3 mm이다.'], problem: '韩国写的是 3 mm' },
    { source: 'CN1#description', country: 'CN', language: 'zh', result: 'same', quotes: ['槽5的宽度为2 mm。'] },
    { source: 'TW1#description', country: 'TW', language: 'zh', result: 'absent' },
  ] },
};
const reply = (...wordings: object[]) => JSON.stringify({ wordings });
const good = { countries: ['JP', 'KR'], statement: '槽 5 宽 3 mm', conditions: 'UNKNOWN（原文没有写明适用条件）' };
async function write(...answers: string[]) { return writeFor(draft, ...answers); }
async function writeFor(draft: ConclusionDraft, ...answers: string[]) {
  const prompts: string[] = [];
  const list = await writeWordings(async (_, { prompt }) => { prompts.push(prompt); return answers[Math.min(prompts.length, answers.length) - 1]!; }, draft);
  return { list, prompts };
}
describe('照另几国的原文写结论', () => {
  it('说法相同的国家合成一条；只交给模型不一致的国家', async () => {
    const { list, prompts } = await write(reply(good));
    expect(list).toEqual([good]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('홈 5');
    expect(prompts[0]).not.toContain('槽5的宽度为2 mm');
  });
  it.each([
    ['漏了国家', reply({ ...good, countries: ['JP'] }), 'KR 须恰好出现一次'],
    ['重复', reply(good, { ...good, countries: ['JP'] }), 'JP 须恰好出现一次'],
    ['多出没有不一致的国家', reply({ ...good, countries: ['JP', 'KR', 'CN'] }), '没有要写 CN'],
    ['照抄原来那一国的数值', reply({ ...good, statement: '槽 5 宽 2 mm' }), 'JP 的原文里没有 2 mm'],
  ])('%s的不能用，说明原因再问一次；仍不行就不给', async (_, bad, why) => {
    const { list, prompts } = await write(bad, reply(good));
    expect([list, prompts.length]).toEqual([[good], 2]);
    expect(prompts[1]).toContain(why);
    await expect(write(bad)).rejects.toThrow(ModelAnswerError);
  });
});

it.each([null, '', '加宽到 9 mm'])('没有对应措施的，模型多写的 %j 不要，回答照样能用', async (requiredMeasure) => {
  const { list, prompts } = await write(reply({ ...good, requiredMeasure }));
  expect([list, prompts.length]).toEqual([[good], 1]);
});
it('失效模式的对应措施也照另几国的原文写，漏了的不能用', async () => {
  const failure = { ...draft, record: { ...draft.record, kind: 'failure_mode' as const, required_measure: '槽 5 加宽到 2 mm' } };
  const full = { ...good, requiredMeasure: '槽 5 加宽到 3 mm' };
  const { list, prompts } = await writeFor(failure, reply(good), reply(full));
  expect(list).toEqual([full]);
  expect(prompts[1]).toContain('没有写对应措施');
  await expect(writeFor(failure, reply({ ...full, requiredMeasure: '槽 5 加宽到 2 mm' }))).rejects.toThrow('原文里没有 2 mm');
  expect(sidesOf({ draft: failure, wordings: [full] }).map((s) => s.requiredMeasure)).toEqual(['槽 5 加宽到 2 mm', '槽 5 加宽到 3 mm']);
});

describe('以哪国的原文为准', () => {
  it('说法相同的合成一栏；还没有写好时，另几国的结论留空，不拿原来那一国的充数', () => {
    expect(sidesOf({ draft, wordings: [good] }).map((s) => [s.countries, s.source, s.statement])).toEqual([[['US', 'CN'], 'US1#description', '槽 5 宽 2 mm'], [['JP', 'KR'], 'JP1#description', '槽 5 宽 3 mm']]);
    expect(sidesOf({ draft, wordings: null }).map((s) => [s.countries, s.statement, s.conditions])).toEqual([[['US', 'CN'], '槽 5 宽 2 mm', draft.record.conditions], [['JP'], '', ''], [['KR'], '', '']]);
  });
  it('各写一条时写明依据哪几国，原来的适用条件留着', () => {
    expect(boundTo(['JP', 'KR'], '高温')).toBe('高温；依据日本、韩国的原文');
    expect(boundTo(['US'], 'UNKNOWN（原文没有写明适用条件）')).toBe('依据美国的原文（原文没有写明适用条件）');
  });
});

it('一次只能选一种处理方式', () => {
  const edit = { version: '000000000000', statement: '甲', conditions: '乙', value: null, sources: ['US1#1'] };
  expect(ConclusionEdit.safeParse({ ...edit, slots: [] }).success).toBe(true);
  expect(ConclusionEdit.safeParse({ ...edit, slots: [], into: { recordId: 'DK-1', hash: 'x' } }).success).toBe(false);
});

it('处理完一条，接着是原来位置上的下一条；最后一条处理完回到前一条', () => {
  const list = ['a', 'b', 'c'].map((x) => ({ at: [x] }) as unknown as Pending);
  expect(list.map((p) => nextOf(list, p)?.at[0])).toEqual(['b', 'c', 'b']);
  expect(nextOf(list.slice(0, 1), list[0]!)).toBeUndefined();
});
