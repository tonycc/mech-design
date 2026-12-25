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

const idsIn = (prompt: string) => [...prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => m[1]);
/** 复核时只改第一个要件的结论 */
const judge = (change: object) => (p: string) => ({ elements: pass(p).elements.map((e, i) => (i ? e : { ...e, ...change })) });
const first = good().claims[0]!.elements[0]!;
const fix = (elements: object[], id = 'US-C1-F1', new_terms: object[] = []) => ({ fixes: [{ id, elements }], new_terms });

it('复核不通过时只改没有通过的要件，其余保留，也不再复核；漏了结论的不算通过', async () => {
  const reject = judge({ ok: false, problem: '多写了油槽' });
  const m = model({ split: [good(), fix([{ ...first, feature: '改过的译述' }])], review: [reject, pass] });
  const out = await run(m.ask);
  const [head, ...rest] = done.independent_claims[0]!.elements;
  expect(out.claims).toEqual([{ claim_no: 1, elements: [{ ...head, feature: '改过的译述' }, ...rest] }, ...done.independent_claims.slice(1)]);
  expect(m.asked[2]).toMatchObject({ step: 'split', prompt: expect.stringContaining('"problem": "多写了油槽"') });
  expect([...m.asked[3]!.prompt.matchAll(/"id": "([^"]+)"/g)].map((x) => x[1])).toEqual(['US-C1-F1']);
  const never = model({ split: [good(), fix([first])], review: [reject] });
  expect((await run(never.ask)).problem).toContain('要件 US-C1-F1：多写了油槽');
  expect(never.count('split')).toBe(3);
  const silent = model({ review: [{ elements: [] }] });
  expect((await run(silent.ask)).problem).toContain('没有给出 US-C1-F1');
  // 复核自己答不好，重拆没有用
  expect([silent.count('split'), silent.count('review')]).toEqual([1, 2]);
});

it('修改时可以把一个要件拆成几个，后面的编号顺延', async () => {
  const cut = first.quote.indexOf(' ', 10);
  const parts = [first.quote.slice(0, cut), first.quote.slice(cut)].map((quote) => ({ ...first, quote }));
  const out = await run(model({ split: [good(), fix(parts)], review: [judge({ ok: false }), pass] }).ask);
  const ids = out.claims![0]!.elements.map((e) => e.id);
  expect(ids).toEqual(ids.map((_, i) => `US-C1-F${i + 1}`));
  expect(ids).toHaveLength(done.independent_claims[0]!.elements.length + 1);
});

it.each([
  ['改了别的要件', fix([first], 'US-C1-F2'), '不用修改'],
  ['没有给出修改', { fixes: [] }, '没有给出要件 US-C1-F1 的修改'],
  ['引文与原来的不同', fix([{ ...first, quote: claim(2) }]), 'DEPENDENT_CLAIM_POLLUTION'],
  ['漏了一段引文', fix([{ ...first, quote: first.quote.slice(0, 10) }]), '不等于全文'],
  ['用语不在清单里', fix([{ ...first, terms: ['nope'] }]), '用语 nope 不在清单里'],
])('修改时%s的不接受，带着原因再改', async (_, bad, reason) => {
  const m = model({ split: [good(), bad, fix([first])], review: [judge({ ok: false }), pass] });
  expect((await run(m.ask)).claims).toHaveLength(2);
  expect(m.asked[3]).toMatchObject({ step: 'split', prompt: expect.stringContaining(reason) });
});

it('正式用语不符的退回；候选用语不够准确的照常通过，记下疑问', async () => {
  const [formal] = first.terms;
  const wrong = { wrong_terms: [{ id: formal, problem: '范围更宽' }] };
  const m = model({ split: [good(), fix([{ ...first, terms: ['pair'] }], undefined, [{ id: 'pair', kind: '功能', name: '成对转动' }])], review: [judge(wrong), judge({ wrong_terms: [{ id: 'pair', problem: '名称不够准确。' }] })] });
  const out = await run(m.ask);
  expect(m.count('split')).toBe(2);
  expect(m.asked[2]!.prompt).toContain('范围更宽');
  expect(out.claims![0]!.elements[0]).toMatchObject({ structure_terms: ['pair'], term_doubts: [{ term: 'pair', problem: '名称不够准确' }] });
  expect(out.terms.map((t) => [t.id, t.kind])).toEqual([['pair', '功能']]);
  // 正式和候选都有时，错的是正式用语仍要退回；漏了主要结构的也退回
  const mixed = changed((a) => { a.claims[0]!.elements[0]!.terms.push('pair'); a.new_terms = [{ id: 'pair', kind: '功能', name: '成对转动' }]; });
  expect((await run(model({ split: [mixed, fix([first])], review: [judge(wrong)] }).ask)).problem).toContain('范围更宽');
  expect((await run(model({ split: [good(), fix([first])], review: [judge({ missing_term: true, missing_problem: '没有对应转动的用语' })] }).ask)).problem).toContain('没有对应转动');
});

it.each([
  ['写了该要件没有列出的用语', { wrong_terms: [{ id: 'nope', problem: '不符' }] }, '没有列出的编号'],
  ['有意见却没有指明用语', { missing_problem: '用语范围比引文宽' }, 'missing_term 是 false'],
  ['把用语的意见写进了 problem', { problem: '用语范围比引文宽' }, 'ok 是 true'],
  ['意见写在约定以外的字段', { term_problem: '用语范围比引文宽' }, 'term_problem'],
])('复核%s：只就这个要件再问一次，仍这样就只退回它', async (_, change, reason) => {
  const m = model({ review: [judge(change), pass] });
  expect((await run(m.ask)).claims).toHaveLength(2);
  expect(m.asked[2]).toMatchObject({ step: 'review', prompt: expect.stringContaining(reason) });
  expect(idsIn(m.asked[2]!.prompt)).toEqual(['US-C1-F1']);
  // 退回时带上复核的意见；修改后说清楚了就通过
  const fixed = model({ split: [good(), fix([first])], review: [judge(change), judge(change), pass] });
  expect((await run(fixed.ask)).claims).toEqual(done.independent_claims);
  expect(fixed.asked[3]).toMatchObject({ step: 'split', prompt: expect.stringContaining('复核没有定论，意见是') });
  expect(fixed.asked[3]!.prompt).toContain(Object.values(change).flat().map((x) => (typeof x === 'string' ? x : x.problem))[0]);
  expect(idsIn(fixed.asked[4]!.prompt)).toEqual(['US-C1-F1']);
  // 始终说不清的不能算通过
  const never = model({ split: [good(), fix([first])], review: [judge(change)] });
  const out = await run(never.ask);
  expect([out.claims, out.problem]).toEqual([undefined, expect.stringContaining('要件 US-C1-F1：复核没有定论')]);
  expect([never.count('split'), never.count('review')]).toEqual([3, 6]);
});

const formalWrong = { wrong_terms: [{ id: first.terms[0], problem: '范围更宽' }] };
/** 全部通过，另外多一条 */
const plus = (extra: object) => (p: string) => ({ elements: [...pass(p).elements, extra] });
const same = () => ({ fixes: done.independent_claims.flatMap((c) => c.elements.map((e) => ({ id: e.id, elements: [{ quote: e.source_clause_quote, feature: e.feature, terms: e.structure_terms }] }))) });

it.each([
  ['编号写错', { id: 'US-C1-F99', ok: true, ...formalWrong }, '范围更宽'],
  ['编号写错且不通过', { id: 'US-C1-F99', ok: false, problem: '漏了限定' }, '漏了限定'],
  ['没有编号', { ok: false, problem: '漏了限定' }, '漏了限定'],
])('复核的意见%s：全部再问一次，仍对不上的不算通过', async (_, extra, said) => {
  const once = model({ review: [plus(extra), pass] });
  expect((await run(once.ask)).claims).toEqual(done.independent_claims);
  expect(idsIn(once.asked[2]!.prompt)).toEqual(idsIn(once.asked[1]!.prompt));
  const never = model({ split: [good(), same()], review: [plus(extra)] });
  expect((await run(never.ask)).claims).toBeUndefined();
  expect(never.asked[3]).toMatchObject({ step: 'split', prompt: expect.stringContaining(said) });
});

it('有一条结论缺编号，其余的照样有效；没有意见的不用全部再问', async () => {
  for (const id of [undefined, 1]) {
    const m = model({ review: [judge({ id }), judge({ id }), pass], split: [good(), fix([first])] });
    expect((await run(m.ask)).claims).toEqual(done.independent_claims);
    expect(idsIn(m.asked[2]!.prompt)).toEqual(['US-C1-F1']);
    expect(m.count('split')).toBe(2);
  }
});

it('再问一个要件时又说别的要件不通过，也算数', async () => {
  const other = { id: 'US-C1-F2', ok: false, problem: '漏了限定' };
  const m = model({ split: [good(), { fixes: same().fixes.filter((f) => f.id === 'US-C1-F2') }], review: [judge({ problem: '说不清' }), plus(other), pass] });
  expect((await run(m.ask)).claims).toEqual(done.independent_claims);
  expect(m.asked[3]!.prompt).toContain('漏了限定');
});

it('退回的意见写明是哪个用语，不混入抄回的原文和填表提示', async () => {
  const odd = judge({ quote: '抄回的引文', feature: '抄回的译述', terms: ['抄回的用语'], ok: 'true', wrong_terms: [{ id: first.terms[0], problem: '' }, { id: 'nope', problem: '不符' }] });
  const m = model({ split: [good(), fix([first])], review: [odd, odd, pass] });
  await run(m.ask);
  const name = wordsFor(library, 'demo-hinge', []).terms.find((t) => t.id === first.terms[0])!.name;
  expect(m.asked[3]!.prompt).toContain(`"problem": "复核没有定论，意见是：用语“${name}”：与引文不符；用语“nope”：不符"`);
});

it('再问时漏答的，保留第一次的意见', async () => {
  const both = (p: string) => ({ elements: pass(p).elements.map((e, i) => (i < 2 ? { ...e, problem: `意见${i + 1}` } : e)) });
  const onlyFirst = (p: string) => ({ elements: pass(p).elements.slice(0, 1) });
  const m = model({ split: [good(), { fixes: same().fixes.filter((f) => f.id === 'US-C1-F2') }], review: [both, onlyFirst, pass] });
  expect((await run(m.ask)).claims).toEqual(done.independent_claims);
  expect(m.asked[3]!.prompt).toContain('意见2');
  expect(m.asked[3]!.prompt).not.toContain('意见1');
});

it('没有一条结论能用、也没有具体意见的停下，不反复重拆', async () => {
  const m = model({ review: [(p: string) => ({ elements: pass(p).elements.map((e) => ({ ...e, confidence: 0.9 })) })] });
  expect((await run(m.ask)).problem).toContain('复核没有给出可用的结果');
  expect([m.count('split'), m.count('review')]).toEqual([1, 2]);
});

it('复核时连不上模型直接抛出，再问时也一样', async () => {
  const down = () => { throw new ModelCallError('连不上'); };
  await expect(run(model({ review: [down] }).ask)).rejects.toThrow('连不上');
  await expect(run(model({ review: [judge({ problem: '说不清' }), down] }).ask)).rejects.toThrow('连不上');
});

it('同一要件的两条结论不一致，按不通过算', async () => {
  const m = model({ split: [good(), fix([first])], review: [plus({ id: 'US-C1-F1', ok: false, problem: '漏了限定' }), pass] });
  expect((await run(m.ask)).claims).toEqual(done.independent_claims);
  expect(m.asked[2]).toMatchObject({ step: 'split', prompt: expect.stringContaining('漏了限定') });
});

it('只给出部分要件的结论，漏掉的只再问漏掉的，仍漏的退回', async () => {
  const some = (p: string) => ({ elements: pass(p).elements.slice(0, 1) });
  const none = { elements: [] };
  const m = model({ split: [good(), { fixes: same().fixes.slice(1) }], review: [some, none, pass] });
  expect((await run(m.ask)).claims).toEqual(done.independent_claims);
  expect(idsIn(m.asked[2]!.prompt)).not.toContain('US-C1-F1');
  expect(m.count('split')).toBe(2);
});

it('再问时没有回答好，第一次说清楚的结论仍然有效', async () => {
  const second = done.independent_claims[0]!.elements[1]!;
  const partly = (p: string) => ({ elements: [{ id: 'US-C1-F1', ok: true, problem: '说不清' }, { id: 'US-C1-F2', ok: false, problem: '漏了限定' }, ...pass(p).elements.slice(2)] });
  const m = model({ split: [good(), { fixes: [fix([first]).fixes[0], { id: 'US-C1-F2', elements: [{ quote: second.source_clause_quote, feature: second.feature, terms: second.structure_terms }] }] }], review: [partly, '不是 JSON', pass] });
  expect((await run(m.ask)).claims).toEqual(done.independent_claims);
  expect(m.asked[3]!.prompt).toContain('漏了限定');
  expect(m.asked[3]!.prompt).toContain('说不清');
});

it('复核把没有意见写成“无”或 null，照常通过，不留疑问', async () => {
  for (const change of [{ problem: '无', wrong_terms: [], missing_term: false, missing_problem: '无。' }, { problem: null, wrong_terms: null, missing_term: null, missing_problem: null }]) {
    const m = model({ review: [judge(change)] });
    expect((await run(m.ask)).claims).toEqual(done.independent_claims);
    expect(m.count('review')).toBe(1);
  }
});

it('类型只给复核看候选用语的，正式用语的不看', async () => {
  const mixed = changed((a) => { a.claims[0]!.elements[0]!.terms = ['two_leaves', 'pair']; a.new_terms = [{ id: 'pair', kind: '功能', name: '成对转动' }]; });
  const m = model({ split: [mixed] });
  await run(m.ask);
  expect(m.asked[0]!.prompt).toMatch(/two_leaves｜零件｜/);
  expect(m.asked[1]!.prompt).toContain('pair｜功能｜成对转动');
  expect(m.asked[1]!.prompt).not.toMatch(/two_leaves｜零件/);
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
  const [e] = done.independent_claims[0]!.elements;
  expect(claimContentHash(original, [{ ...e!, term_doubts: [{ term: e!.structure_terms[0]!, problem: '疑问' }] }])).toBe(claimContentHash(original, [e!]));
});

it('处理方法页的专利流程与实际运行的先后一致', () => {
  const steps = METHODS.patent.steps.map((s) => s.name);
  expect(steps).toEqual(['查找家族', '抓取原文', '解析权利要求', '拆解要件', '核对引文', '复核译述', '标注部位', '发布', '提炼设计知识', '核对出处', '复核设计知识', '发布设计知识', '审定']);
});
