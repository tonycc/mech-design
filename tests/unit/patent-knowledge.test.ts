import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withoutSources } from '@mech-design/server';
import { compareStructure, KnowledgeRecord, recordHash, textHash } from '@mech-design/shared';
import { type AuditContext, auditConclusion, checkAround, checkLibrary, compareWithout, differencesOf, knowledgeHash, readClaimed, readLibrary, sentencesOf, sourceState } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN, FAMILY, noSamples, SAMPLES } from '../library.ts';

let copy: Copy;
beforeEach(() => { copy = new Copy(); });
afterEach(() => copy.dispose());

const errors = () => checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'error').map((i) => i.message);
const warnings = () => checkLibrary(readLibrary(copy.root)).filter((i) => i.level !== 'error').map((i) => i.message);
const compared = (term: string) => {
  const library = readLibrary(copy.root);
  const family = library.families[0]!;
  return compareWithout(library, family, [...library.vocabularies.values()].flatMap((v) => v.terms).find((t) => t.id === term)!);
};
const results = (term: string) => compared(term).patents.flatMap((p) => p.problem ? [`${p.country} ${p.problem}`] : p.claims.map((c) => `${p.country}${c.claimNo} ${c.result}`));

describe('去掉一个要件后各国的结果', () => {
  it('逐国逐条得出；没有拆解的写不能判断，外观设计不参与', () => {
    expect(results('tapered_pin_end')).toEqual(['US1 has', 'US3 absent', 'US4 unknown', 'US5 unknown', 'KR1 absent', 'EP 未拆解', 'DE 未拆解']);
    const { text } = compared('tapered_pin_end');
    expect(text).toContain('美国权利要求 1 要求“带锥度的销轴端部”，去掉后字面上缺少该技术特征，权利要求 3 没有要求');
    expect(text).toContain('韩国的独立权利要求都没有要求“带锥度的销轴端部”');
    expect(text).toContain('欧洲、德国未拆解，不能判断');
    expect(text).not.toMatch(/侵权|规避|中国/);
  });

  it('没有取到原文、解析失败的写不能判断', () => {
    copy.edit(`${FAMILY}/EP90000003.1.yaml`, (d) => { d.parse_state = 'not_fetched'; }).edit(`${FAMILY}/DE209000000004.yaml`, (d) => { d.parse_state = 'failed'; });
    expect(compared('tapered_pin_end').text).toMatch(/欧洲未取到原文，不能判断；德国解析失败，不能判断/);
  });

  it('含候选用语、对应有疑问或写得更宽的，都不能得出缺少', () => {
    const kr = (change: (e: any) => void) => copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => change(d.independent_claims[0].elements[0]));
    copy.edit(`${DOMAIN}/domain_schema.yaml`, (d) => {
      d.structure_terms.push({ id: 'odd_end', kind: '零件', name: '异形端部', key: true, candidate: true });
      d.structure_terms.push({ id: 'pin_end', kind: '零件', name: '销轴端部', includes: ['带锥度的销轴端部'], key: true });
    });
    kr((e) => { e.structure_terms = ['two_leaves', 'odd_end']; });
    expect(errors()).toEqual([]);
    expect(results('tapered_pin_end')).toContain('KR1 unknown');
    kr((e) => { e.structure_terms = ['two_leaves', 'pin_end']; });
    expect(results('tapered_pin_end')).toContain('KR1 unknown');
    expect(compared('tapered_pin_end').text).toContain('写的是范围更宽的“销轴端部”');
    kr((e) => { e.structure_terms = ['two_leaves', 'tapered_pin_end']; e.term_doubts = [{ term: 'tapered_pin_end', problem: '说的是圆端' }]; });
    expect(results('tapered_pin_end').join()).toContain('KR1 unknown');
  });

  it('原文写“甲或乙”的不能判断；没有择一写法的多条用语是并列；别处另有明确要求的仍算要求', () => {
    // 比对只看记录，这里只换引文，不管它与原文是否一致
    const us = (quote: string, more: string[] = []) => copy.edit(`${FAMILY}/US90000001.yaml`, (d) => {
      d.independent_claims = [{ claim_no: 1, elements: [quote, ...more].map((q, i) => ({ id: `US-C1-F${i + 1}`, source_clause_quote: q, feature: '示例', structure_terms: i ? ['tapered_pin_end'] : ['tapered_pin_end', 'pin_pressed_into_leaf'] })) }];
    });
    const first = () => results('tapered_pin_end')[0];
    for (const quote of [
      'the pin is tapered or pressed', 'at least one\nof a tapered pin and a pressed pin', 'one of a taper and a press fit', 'one of the group consisting of a taper and a press fit', 'one of the following: a taper, a press fit', 'one of the screw and the rivet', 'one of the screws and rivets', 'an end selected from the group consisting of a taper and a press fit', '带锥度或者压入的销轴', '锥度、压入中的任一种', '锥度和压入中的至少一个', 'テーパまたは圧入', 'テーパ又は圧入', 'テーパ若しくは圧入',
      'テーパと圧入の少なくとも１つ', '테이퍼 또는 압입', '테이퍼 및 압입 중 적어도 하나', 'verjüngt oder eingepresst', 'conique ou emmanché',
    ]) {
      us(quote);
      expect([quote, first()]).toEqual([quote, 'US1 unknown']);
    }
    expect(compared('tapered_pin_end').text).toContain('美国权利要求 1 原文是择一写法，不能判断');
    // 只对应一条用语的也一样
    us('the pin is tapered or pressed');
    copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms = ['tapered_pin_end']; });
    expect(first()).toBe('US1 unknown');
    for (const quote of ['the pin is tapered and pressed for the door orifice', 'a tapered pin pressed into one of the leaves', '带锥度并压入的销轴', '至少一部分带锥度', 'テーパの少なくとも一部', 'der Türrahmen, où']) {
      us(quote);
      expect([quote, first()]).toEqual([quote, 'US1 has']);
    }
    // 两种可能拆成了相邻的两个要件
    us('the pin having a tapered end', ['or a pressed end']);
    expect(first()).toBe('US1 unknown');
    // 拆成三个以上的，每一个都算
    us('the pin having a tapered end,', ['a pressed end,', 'or a glued end']);
    expect(first()).toBe('US1 unknown');
    us('the pin is tapered or pressed', ['the tapered pin']);
    expect(first()).toBe('US1 has');
    expect(compared('tapered_pin_end').quotes.map((q) => q.text)).toContain('the tapered pin');
    expect(compared('tapered_pin_end').quotes.map((q) => q.text)).not.toContain('the pin is tapered or pressed');
  });

  it('没有人确认过的名称不写成规避参考，结构方案选用了就算确认；没有一条权利要求要求的也不写', () => {
    const written = () => { const library = readLibrary(copy.root); return differencesOf(library, library.families[0]!).map((c) => c.term.id).sort(); };
    copy.edit(`${DOMAIN}/domain_schema.yaml`, (d) => {
      d.structure_terms.find((t: any) => t.id === 'pin_pressed_into_leaf').candidate = true;
      d.structure_terms.push({ id: 'unused', kind: '零件', name: '没有用到的', key: true });
    });
    expect(written()).toEqual(['pin_joins_leaves', 'pin_pressed_into_leaf', 'tapered_pin_end', 'two_leaves']);
    copy.edit(`${DOMAIN}/records/knowledge/structures.yaml`, (d) => { for (const k of d.knowledge) delete k.structure_terms.pin_pressed_into_leaf; });
    expect(written()).toEqual(['pin_joins_leaves', 'tapered_pin_end', 'two_leaves']);
  });

  it('只改要件编号和译述，结果的校验值不变；改了对应的用语就变', () => {
    const before = compared('tapered_pin_end').hash;
    copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { const e = d.independent_claims[0].elements[1]; e.id = 'US-C1-F9'; e.feature = '换个说法'; });
    expect(compared('tapered_pin_end').hash).toBe(before);
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms.push('tapered_pin_end'); });
    expect(compared('tapered_pin_end').hash).not.toBe(before);
  });

  it('与结构比对得出的缺少要件一致，写有择一写法的也一样', () => {
    const library = readLibrary(copy.root);
    const family = library.families[0]!;
    const terms = [...library.vocabularies.values()].flatMap((v) => v.terms);
    for (const { term, patents } of differencesOf(library, family)) {
      const presence = Object.fromEntries(terms.map((t) => [t.id, t.id === term.id ? 'no' as const : 'yes' as const]));
      for (const p of patents.filter((x) => !x.problem)) {
        const claims = family.patents.find((x) => x.record.doc_id === p.docId)!.record.independent_claims.map((x) => ({ claimNo: x.claim_no, kind: 'independent' as const, elements: x.elements }));
        const missing = claims.filter((x) => compareStructure({ structureTerms: presence, equivalenceRisk: null }, { parseState: 'elements_done', claims: [x] }, terms).verdict === 'missing').map((x) => x.claimNo);
        expect([p.docId, term.id, missing]).toEqual([p.docId, term.id, p.claims.filter((c) => c.result === 'has' && claims.some((x) => x.claimNo === c.claimNo)).map((c) => c.claimNo)]);
      }
    }
  });
});

describe('规避参考的成文核对', () => {
  const problems = (statement: string, lacking?: string[]) => checkAround(compared('tapered_pin_end'), statement, lacking).join('；');
  it('写到国家、专利号、权利要求和法律结论的都不通过', () => {
    expect(problems('去掉用 7075-T6 制成的锥度端部')).toContain('牌号 7075-T6 不在引文里');
    expect(problems('销轴端部不做锥度', ['US90000001#1'])).toBe('');
    for (const bad of ['在韩国销轴端部不做锥度', '在 KR 不做锥度', 'US9000001B2 不做锥度', '销轴端部不做锥度，不侵权', '不做锥度即可规避', '不做锥度，不落入权利要求']) expect(problems(bad)).not.toBe('');
    expect(problems('锥度改为 5 mm 的平端')).toContain('5 mm 不在引文里');
  });
  it('把一国的差异说成别国的，与程序算出的不符', () => {
    expect(problems('销轴端部不做锥度', ['US90000001#1', 'KR1020900000002#1'])).toContain('KR1020900000002#1 没有要求这个要件');
    expect(problems('销轴端部不做锥度', ['EP90000003.1#1'])).toMatch(/EP90000003\.1#1 没有要求这个要件，或不能判断.*US90000001#1 要求这个要件/);
  });
});

describe('提炼的设计知识在记录里', () => {
  const SOURCE = 'US90000001#description';
  const quoted = (text = 'The pin is lubricated by an oil groove.') => ({
    record_id: 'DK-DEMO-003', kind: 'mechanism', statement: '油槽给销轴供油', sources: [SOURCE], conditions: 'x', credibility: 'x', reviewed_by: null,
    source_quotes: [{ source: SOURCE, text }], source_basis: { texts: { [SOURCE]: textHash('The pin is lubricated by an oil groove.') } },
  });
  const add = (record: object) => copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => d.knowledge.push(record));
  const description = (text: string) => copy.edit(`${FAMILY}/US90000001.text.json`, (d) => { d.description = text; });

  it('引文须逐字出自所标的原文', () => {
    add(quoted());
    expect(errors()).toEqual([]);
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.knowledge.at(-1).source_quotes[0].text = 'The pin is lubricated by an oil hole.'; });
    expect(errors()).toEqual([expect.stringContaining('DK-DEMO-003 的引文在所标的原文里找不到')]);
  });
  it('写了引文须写校验值，出处须在来源里；论文和手册的原文不能写', () => {
    const { source_basis: _, ...rest } = quoted();
    expect(KnowledgeRecord.safeParse(rest).success).toBe(false);
    expect(KnowledgeRecord.safeParse({ ...quoted(), sources: ['US90000001#1'] }).success).toBe(false);
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.references = [{ ref_id: 'REF-1', kind: 'handbook', title: '示例手册', author_or_publisher: '示例', edition: '2020' }]; });
    add({ ...quoted(), sources: ['REF-1#1'], source_quotes: [{ source: 'REF-1#1', text: 'x' }], source_basis: {} });
    expect(errors().join()).toContain('原文不写进记录');
  });
  it('原文换过以后引文还在的不算变，不在的提示来源已变，不拦住其他改动', () => {
    add(quoted());
    description('Door hinge. The pin is lubricated by an oil groove.');
    expect([errors(), warnings().filter((m) => m.includes('来源已变'))]).toEqual([[], []]);
    description('The pin is dry.');
    expect(errors()).toEqual([]);
    expect(warnings()).toContainEqual(expect.stringContaining('DK-DEMO-003 的来源已变'));
    const library = readLibrary(copy.root);
    expect(sourceState(library, library.knowledge.find((k) => k.record.record_id === 'DK-DEMO-003')!.record)).toMatchObject({ same: false, changed: true });
  });
  it('各国结果须与技术特征的记录相符', () => {
    const c = compared('tapered_pin_end');
    const around = { record_id: 'DK-DEMO-003', kind: 'design_around', statement: '销轴端部不做锥度', literal_check: c.text, sources: c.sources, conditions: 'x', credibility: 'x', reviewed_by: null, source_quotes: c.quotes, source_basis: { comparison: { family_id: 'FAM-DEMO', term: 'tapered_pin_end', hash: c.hash } } };
    add(around);
    expect(errors()).toEqual([]);
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { d.knowledge.at(-1).literal_check = '各国都缺少'; });
    expect(errors()).toEqual([expect.stringContaining('写的各国结果与技术特征记录不符')]);
  });
  it('以前用旧叫法写的各国结果仍然相符，来源也不算变化', () => {
    const c = compared('tapered_pin_end');
    const old = c.text.replaceAll('技术特征', '要件');
    expect(old).not.toBe(c.text);
    // 校验值仍按以前的写法算，否则全部已有记录都会重新提炼
    expect(c.hash).toBe(recordHash([old, c.sources, c.quotes]));
    add({ record_id: 'DK-DEMO-003', kind: 'design_around', statement: '销轴端部不做锥度', literal_check: old, sources: c.sources, conditions: 'x', credibility: 'x', reviewed_by: null, source_quotes: c.quotes, source_basis: { comparison: { family_id: 'FAM-DEMO', term: 'tapered_pin_end', hash: c.hash } } });
    expect([errors(), warnings().filter((m) => m.includes('来源已变'))]).toEqual([[], []]);
  });
  it('已有记录的核对不受新增栏目影响；换了校验值不作废核对，改了引文就作废', () => {
    const library = readLibrary(copy.root);
    const record = KnowledgeRecord.parse(quoted());
    const hash = knowledgeHash(library, record);
    expect(knowledgeHash(library, { ...record, source_basis: { texts: { [SOURCE]: '000000000000' } } })).toBe(hash);
    expect(knowledgeHash(library, { ...record, source_quotes: [{ source: SOURCE, text: '别的' }] })).not.toBe(hash);
    expect(library.knowledge.map((k) => knowledgeHash(library, k.record)).every((h) => /^[0-9a-f]{12}$/.test(h))).toBe(true);
  });
  it.skipIf(noSamples)('真实样板的每条知识都能算出校验值', () => {
    const real = readLibrary(SAMPLES);
    expect(real.knowledge.map((k) => knowledgeHash(real, k.record)).filter((h) => /^[0-9a-f]{12}$/.test(h))).toHaveLength(real.knowledge.length);
  });
});

it('按句切开，拼起来就是全文，不在小数处断开', () => {
  const text = 'The gap is 0.5 mm. Fig. 2 shows it. 销轴磨损。因此加油。';
  expect(sentencesOf(text).map((s) => s.text).join('')).toBe(text);
  expect(sentencesOf(text).map((s) => s.text.trim())).toContain('The gap is 0.5 mm.');
  expect(sentencesOf(text).map((s) => s.text)).toContain('销轴磨损。');
});

describe('附图标号', () => {
  const text = 'The pin 12 passes through the sleeve 14 . The pin 12 is pressed into the leaf 16 , and the leaf 16 stays level. The preload is 5 here. The hardness is 60, and a hardness of 60 is kept.';
  const check = (more: object) => auditConclusion(readClaimed({ kind: 'mechanism', quotes: [{ page: 1, text: 'The pin 12 is pressed into the leaf 16 , and the leaf 16 stays level. The preload is 5 here.' }], ...more }, 'en'), {
    patent: { language: 'en' }, format: 'txt', kind: 'paper', refId: 'US90000001', pages: new Map([[1, { no: 1, heading: null, firstLine: null, text, scanned: false }]]), slots: [], symptoms: [],
  } as unknown as AuditContext);

  it('结论和适用条件带着标号的退回重写，不直接进入待处理；去掉标号就通过', () => {
    const { problems, final } = check({ statement: '销12压入页板16后，页板保持水平', conditions: '销12已压入' });
    expect(final).toEqual([]);
    expect(problems).toEqual([expect.stringMatching(/结论里的 12、16 像是附图标号/), expect.stringMatching(/适用条件里的 12 像是附图标号/)]);
    expect(check({ statement: '销压入页板后，页板保持水平', conditions: '销已压入' })).toMatchObject({ problems: [], final: [] });
  });

  it('原文没有写单位的数量不当作标号，仍直接进入待处理', () => {
    const { problems, final } = check({ statement: '销12的预紧量为 5', conditions: '' });
    expect(final).toEqual(['有数值没有单位：结论里的 5']);
    expect(problems.join()).not.toContain('5');
  });

  const audit = (text: string, statement: string, language = 'en', patent = true) => {
    const { problems, final } = auditConclusion(readClaimed({ kind: 'mechanism', statement, conditions: '', quotes: [{ page: 1, text }] }, language), {
      ...(patent ? { patent: { language } } : {}), format: 'txt', kind: 'paper', refId: 'US90000001', pages: new Map([[1, { no: 1, heading: null, firstLine: null, text, scanned: false }]]), slots: [], symptoms: [],
    } as unknown as AuditContext);
    return { label: problems.join().includes('像是附图标号'), final: final.join() };
  };

  it.each([
    ['The pin 12 is round. The pin 12 is hard.', '销12是圆的', 'en'],
    ['销12穿过套筒，销(12)压入页板', '销12压入页板', 'zh'],
    ['ピン12は葉板に圧入される。ピン12の端部', '销12压入页板', 'ja'],
    ['핀(12)은 둥글다. 핀(12)을 누른다', '销12是圆的', 'ko'],
    ['The hole 25 d is large. The hole 25 d is round.', '孔25d较大', 'en'],
  ])('认得出的标号退回重写：%s', (text, statement, language) => {
    expect(audit(text, statement, language)).toEqual({ label: true, final: '' });
  });

  it.each([
    ['The surface hardness 60 is kept. A hardness 60 or more prevents wear.', '硬度60以上可防止磨损', 'en'],
    ['表面硬度60以上可防止磨损。芯部硬度60时易断裂。', '硬度60以上可防止磨损', 'zh'],
    ['硬度60以上で摩耗を防ぐ。表面硬度60とする。', '硬度60以上可防止磨损', 'ja'],
    ['경도 60 이상이면 마모를 막는다. 표면경도 60 이다.', '硬度60以上可防止磨损', 'ko'],
    ['The speed 300 is exceeded and the pin wears. The speed 300 is a limit.', '转速超过300时销磨损', 'en'],
    ['The length 60 mm of the arm. A length 60 mm is used. With a length 60 the arm bends.', '长度60时臂会弯', 'en'],
    ['The arm 60 mm long. The arm 60 mm wide. The arm bends at 60 here.', '到60时臂会弯', 'en'],
    ['硬度为60，淬火后硬度为60', '硬度为60', 'zh'],
    ['The pin 60 or more in number. The pin 60 or more is used.', '销60以上时可靠', 'en'],
  ])('真正缺单位的数量不当作标号，直接进入待处理：%s', (text, statement, language) => {
    expect(audit(text, statement, language)).toEqual({ label: false, final: expect.stringContaining('有数值没有单位') });
  });

  it('论文和手册不判断标号', () => {
    expect(audit('The pin 12 is round. The pin 12 is hard.', '销12是圆的', 'en', false)).toEqual({ label: false, final: '有数值没有单位：结论里的 12' });
  });
});

describe('程序撤回出处以后，等着换掉那一条的草稿', () => {
  const [A, B] = ['US90000001#description', 'US80000001#description'];
  const review = { reviewed_by: null, reviewed_on: null, reviewed_hash: null, severity: null };
  const [from, to] = [{ hash: 'before', review }, { hash: 'after', review }];
  const gone = { recordId: 'DK-DEMO-001', from, to, sources: [B], quotes: [{ source: B, text: 'dust' }] };
  const record = { kind: 'mechanism' as const, statement: '示例', credibility: '示例' };

  it('重新处理文档得出的：不再留住撤回的来源', () => {
    const added = { sources: [A, B], component_slots: [], architectures: [], symptom_tags: [] };
    const draft = { domain: 'demo-hinge', replaces: 'DK-DEMO-001', record, base: { ...from, added, related: ['DK-DEMO-001'] } };
    expect(withoutSources(draft, gone)).toEqual({ ...draft, base: { ...draft.base, ...to, added: { ...added, sources: [A] } } });
  });

  it('同一来源还有别的引文的留着；撤回以前就有人动过的，或去掉后没有来源的，不改', () => {
    const draft = { domain: 'demo-hinge', replaces: 'DK-DEMO-001', seen: from, record: { ...record, sources: [A, B], source_quotes: [{ source: B, text: 'dust' }, { source: B, text: 'rust' }], source_basis: { texts: { [B]: 'x' } } } };
    expect(withoutSources(draft, gone)!.record).toMatchObject({ sources: [A, B], source_quotes: [{ source: B, text: 'rust' }] });
    expect(withoutSources({ ...draft, seen: { ...from, review: { ...review, reviewed_by: '示例' } } }, gone)).toBeUndefined();
    expect(withoutSources({ ...draft, record: { ...record, sources: [B] } }, gone)).toBeUndefined();
  });
});
