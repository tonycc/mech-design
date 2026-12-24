import { expect, it } from 'vitest';
import { ModelAnswerError, ModelCallError } from '@mech-design/server';
import { claimContentHash, METHODS, StructureTerm, textHash } from '@mech-design/shared';
import { type Ask, auditQuotes, readLibrary, sliceOriginal, splitPatent, type SplitTask, wordsFor } from '@mech-design/wiki-compiler';
import { DEMO } from '../library.ts';

const library = readLibrary(DEMO);
const { record: done, text } = library.families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!;
const record = { ...done, parse_state: 'not_split' as const, independent_claims: [] };
const claim = (n: number) => text.claims.find((c) => c.claim_no === n)!.text;

/** 正确的回答：照抄样板里拆好的要件 */
const good = () => ({
  claims: done.independent_claims.map((c) => ({ claim_no: c.claim_no, elements: c.elements.map((e) => ({ quote: e.source_clause_quote, feature: e.feature, terms: [...e.structure_terms] })) })),
  new_terms: [] as { id: string; kind: string; name: string }[],
});
type Answer = ReturnType<typeof good>;
const changed = (change: (a: Answer) => void) => { const a = good(); change(a); return a; };
const pass = (prompt: string) => ({ elements: [...prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => ({ id: m[1], ok: true })) });

/** 逐次给出回答；最后一个一直用。对象转成 JSON，函数用来抛错 */
function model(answers: { split?: unknown[]; review?: unknown[]; slots?: unknown[] }) {
  const asked: { step: string; prompt: string }[] = [];
  const ask: Ask = async (step, { prompt }) => {
    const n = asked.filter((a) => a.step === step).length;
    asked.push({ step, prompt });
    const list = answers[step as 'split'] ?? [step === 'split' ? good() : step === 'review' ? pass : { slots: ['pin_joint'] }];
    const answer = list[Math.min(n, list.length - 1)];
    const value = typeof answer === 'function' ? answer(prompt) : answer;
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  return { ask, asked, count: (step: string) => asked.filter((a) => a.step === step).length };
}
const run = (ask: Ask, change: Partial<SplitTask> = {}) => splitPatent({ title: '合页', record, text, words: wordsFor(library, 'demo-hinge', []), needSplit: true, needSlots: true, ask, ...change });

it('一次通过：编号由程序给，部位由模型标', async () => {
  const m = model({ split: [`好的：\n\`\`\`json\n${JSON.stringify(good())}\n\`\`\``] });
  const out = await run(m.ask);
  expect(out.claims).toEqual(done.independent_claims);
  expect([out.problem, out.terms, out.slots]).toEqual([undefined, [], ['pin_joint']]);
  expect(m.asked.map((a) => a.step)).toEqual(['split', 'review', 'slots']);
});

const BAD: [string, (a: Answer) => void, string][] = [
  ['漏拆一条权利要求', (a) => { a.claims.pop(); }, '漏拆了独立权利要求 3'],
  ['漏拆一个要件', (a) => { a.claims[0]!.elements.pop(); }, '不等于全文'],
  ['拆了从属权利要求', (a) => { a.claims.push({ ...a.claims[0]!, claim_no: 2 }); }, '权利要求 2 不是独立权利要求'],
  ['同一条拆了两遍', (a) => { a.claims.push(a.claims[0]!); }, '权利要求 1 重复'],
  ['混入从属特征', (a) => { a.claims[0]!.elements.push({ ...a.claims[0]!.elements[0]!, quote: claim(2) }); }, 'DEPENDENT_CLAIM_POLLUTION'],
  ['改写了引文', (a) => { a.claims[0]!.elements[0]!.quote = 'A hinge with a first leaf'; }, '引文在原文中找不到'],
  ['用语不在清单里', (a) => { a.claims[0]!.elements[0]!.terms = ['nope']; }, '用语 nope 不在清单里'],
  ['译述不是中文', (a) => { a.claims[0]!.elements[0]!.feature = 'two leaves'; }, 'feature 不是中文'],
];
it.each(BAD)('%s：带着原因重拆', async (_, change, reason) => {
  const m = model({ split: [changed(change), good()] });
  expect((await run(m.ask)).claims).toHaveLength(2);
  expect(m.asked[1]).toMatchObject({ step: 'split', prompt: expect.stringContaining(reason) });
  const bad = model({ split: [changed(change)] });
  const out = await run(bad.ask);
  expect(out).toMatchObject({ terms: [], slots: ['pin_joint'], problem: expect.stringContaining(reason) });
  expect(out.claims).toBeUndefined();
  // 核对不通过的不送去复核
  expect([bad.count('split'), bad.count('review')]).toEqual([3, 0]);
});

it('回答不是 JSON、没写完或被拒绝，算这一次没有通过', async () => {
  const refuse = () => { throw new ModelAnswerError('模型拒绝回答'); };
  const m = model({ split: ['我不确定', refuse, good()] });
  expect((await run(m.ask)).claims).toHaveLength(2);
  expect((await run(model({ split: [refuse] }).ask)).problem).toContain('模型拒绝回答');
});

it('连不上模型时直接停下，不记为拆解失败', async () => {
  await expect(run(model({ split: [() => { throw new ModelCallError('连不上'); }] }).ask)).rejects.toThrow('连不上');
});

it('复核不通过时重拆；漏了结论的不算通过', async () => {
  const reject = (p: string) => ({ elements: pass(p).elements.map((e, i) => (i ? e : { id: e.id, ok: false, problem: '多写了油槽' })) });
  const m = model({ review: [reject, pass] });
  expect((await run(m.ask)).claims).toHaveLength(2);
  expect(m.asked[2]).toMatchObject({ step: 'split', prompt: expect.stringContaining('US-C1-F1：多写了油槽') });
  expect((await run(model({ review: [reject] }).ask)).problem).toContain('多写了油槽');
  const silent = model({ review: [{ elements: [] }] });
  expect((await run(silent.ask)).problem).toContain('没有给出 US-C1-F1');
  // 复核自己答不好，重拆没有用
  expect([silent.count('split'), silent.count('review')]).toEqual([1, 2]);
});

it('没有现成用语的列为候选；叫法相同的用现有的，编号不与别处重复', async () => {
  const words = wordsFor(library, 'demo-hinge', []);
  const answer = changed((a) => {
    a.new_terms = [{ id: 'Leaf Pair', kind: '零件', name: '两片合页板' }, { id: 'pin-tip', kind: '零件', name: '销尖' }, { id: 'unused', kind: '零件', name: '没用到' }];
    a.claims[0]!.elements[0]!.terms = ['Leaf Pair'];
    a.claims[0]!.elements[1]!.terms = ['pin-tip', 'pin-tip'];
  });
  words.ids.add('pin_tip');
  const out = await run(model({ split: [answer] }).ask, { words });
  expect(out.claims![0]!.elements.map((e) => e.structure_terms)).toEqual([['two_leaves'], ['pin_tip_2']]);
  expect(out.terms).toEqual([StructureTerm.parse({ id: 'pin_tip_2', kind: '零件', name: '销尖', key: true, candidate: true })]);
  // 写入后，同族下一件接着用
  words.terms.push(...out.terms);
  const again = await run(model({ split: [answer] }).ask, { words });
  expect(again.terms).toEqual([]);
});

it('新用语的编号与现有的相同而叫法不同，另给编号，不并入现有的', async () => {
  const answer = changed((a) => { a.new_terms = [{ id: 'two_leaves', kind: '零件', name: '三片页板' }]; });
  const out = await run(model({ split: [answer] }).ask);
  expect(out.claims![0]!.elements[0]!.structure_terms).toEqual(['two_leaves_2']);
  expect(out.terms.map((t) => [t.id, t.name])).toEqual([['two_leaves_2', '三片页板']]);
  const twice = changed((a) => { a.new_terms = ['甲件', '乙件'].map((name) => ({ id: 'part', kind: '零件', name })); });
  expect((await run(model({ split: [twice] }).ask)).problem).toContain('part 写了两个不同的意思');
});

it('没有独立权利要求的不调用拆解；部位不在清单里就再问一次', async () => {
  const m = model({ slots: [{ slots: ['nope'] }, { slots: ['pin_joint', 'pin_joint'] }] });
  const out = await run(m.ask, { record: { ...record, independent_claim_numbers: [] } });
  expect(out).toMatchObject({ problem: expect.stringContaining('人工确认'), slots: ['pin_joint'] });
  expect([m.count('split'), m.count('slots')]).toEqual([0, 2]);
  expect((await run(m.ask, { needSlots: false })).slots).toBeUndefined();
});

it('标注没有完成与确实标不出分开；出错时拆好的要件仍在', async () => {
  expect(await run(model({ slots: [{ slots: [] }] }).ask)).toMatchObject({ slots: [] });
  const bad = await run(model({ slots: [{ slots: ['nope'] }] }).ask);
  expect([bad.slots, bad.slotProblem, bad.claims?.length]).toEqual([undefined, '清单里没有 nope', 2]);
  const down = await run(model({ slots: [() => { throw new ModelCallError('连不上'); }] }).ask);
  expect([down.slots, down.slotProblem, down.claims?.length, down.callError?.message]).toEqual([undefined, '连不上', 2, '连不上']);
});

it('验收用的改坏：只坏一次会重拆成功，每次都坏则不通过', async () => {
  for (const [kind, reason] of [['missing', '漏拆了独立权利要求 3'], ['dependent', 'DEPENDENT_CLAIM_POLLUTION']] as const) {
    const once = model({});
    expect((await run(once.ask, { spoil: { kind, always: false } })).claims).toHaveLength(2);
    expect(once.count('split')).toBe(2);
    expect((await run(model({}).ask, { spoil: { kind, always: true } })).problem).toContain(reason);
  }
});

it('写入的引文是原文的一段，空白以原文为准', () => {
  const original = ' A  hinge\ncomprising:\u200b a pin;  and a leaf. ';
  const slices = sliceOriginal(original, ['Ahinge comprising:', 'a pin; and', 'a leaf.']);
  expect(slices).toEqual(['A  hinge\ncomprising:', 'a pin;  and', 'a leaf.']);
  const own = { ...text, claims: [{ claim_no: 1, kind: 'independent' as const, refers_to: [], text: original, hash: textHash(original) }] };
  expect(auditQuotes(1, slices.map((q, i) => ({ id: `F${i}`, source_clause_quote: q })), own)).toEqual([]);
  expect(claimContentHash(original, [])).toBe(claimContentHash(original.trim(), []));
});

it('处理方法页把这几步标为已开放', () => {
  const open = METHODS.patent.steps.filter((s) => s.open).map((s) => s.name);
  expect(open).toEqual(['查找家族', '抓取原文', '解析权利要求', '拆解要件', '核对引文', '复核译述', '标注部位', '发布']);
});
