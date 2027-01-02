import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { choicesIn, type ClaimElement, compareStructure, isChoice, type StructureTerm, type TermPresence } from '@mech-design/shared';
import { checkLibrary, type Library, readLibrary, renderPages } from '@mech-design/wiki-compiler';
import { DEMO, noSamples, REPO, SAMPLES } from '../library.ts';

// 确认过的原型里写着每种结构对每件专利的结果，程序算出的须逐格相同
const html = readFileSync(join(REPO, 'docs/prototypes/knowledge-portal.html'), 'utf8');
const prototype: { schemes: any[] } = JSON.parse(/<script id="data" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!);
const CODE = { full: 'complete', ask: 'counsel', open: 'depends', miss: 'missing' } as Record<string, string>;

function computed(library: Library, name: string, docId: string) {
  const { record } = library.knowledge.find((k) => k.record.kind === 'structure' && k.record.statement === name)!;
  const { record: patent, text } = library.families.flatMap((f) => f.patents).find((p) => p.record.doc_id === docId)!;
  const split = new Map(patent.independent_claims.map((c) => [c.claim_no, c.elements]));
  const terms = [...library.vocabularies.values()].flatMap((v) => v.terms);
  const result = compareStructure(
    { structureTerms: record.structure_terms!, equivalenceRisk: record.equivalence_risk ?? null },
    { parseState: patent.parse_state, claims: text.claims.map((c) => ({ claimNo: c.claim_no, kind: c.kind, elements: split.get(c.claim_no) ?? null })) },
    terms,
  );
  const short = new Map(terms.map((t) => [t.id, t.short_name ?? t.name]));
  return {
    verdict: result.verdict,
    elements: result.claims.flatMap((c) => c.elements.map((e) => e.id)),
    why: result.equivalenceRisk ?? [...new Set(result.claims.map((c) => c.terms.map((t) => short.get(t)).join('、')))].join('；'),
    quoted: result.claims.every((c) => c.elements.every((e) => text.claims.find((x) => x.claim_no === c.claimNo)!.text.replace(/\s/g, '').includes(e.quote.replace(/\s/g, '')))),
  };
}

describe.each([...(noSamples ? [] : [['样板', SAMPLES, 6, 36] as const]), ['虚构品类', DEMO, 3, 6] as const])('%s的结构结果与原型一致', (_, root, structures, cells) => {
  const library = readLibrary(root);
  // 原型里各种产品放在一个库，这里只对照这份记录里有的专利；件数在下面核对，不会悄悄漏掉
  const docs = new Set(library.families.flatMap((f) => f.patents.map((p) => p.record.doc_id)));
  const schemes: any[] = prototype.schemes.map((s) => ({ ...s, cells: Object.fromEntries(Object.entries<any>(s.cells).filter(([doc]) => docs.has(doc))) })).filter((s) => Object.keys(s.cells).length);
  const table: [string, string, any][] = schemes.flatMap((s: any) => Object.entries<any>(s.cells).map(([doc, cell]): [string, string, any] => [s.name, doc, cell]));
  it('没有多出或缺少的结构', () => {
    expect(library.knowledge.filter((k) => k.record.kind === 'structure').map((k) => k.record.statement).sort()).toEqual(schemes.map((s: any) => s.name).sort());
    expect([schemes.length, table.length]).toEqual([structures, cells]);
  });
  it.each(table)('%s / %s', (name, doc, cell) => {
    expect(computed(library, name, doc)).toEqual({ verdict: CODE[cell.v], elements: cell.els ?? [], why: cell.why ?? '', quoted: true });
  });
  it.each<[string, any]>(schemes.map((s: any) => [s.name, s]))('%s 的相关记录', (name, s) => {
    const { record } = library.knowledge.find((k) => k.record.statement === name && k.record.kind === 'structure')!;
    expect(record.related_records).toEqual([...s.k, ...s.fm]);
  });
});

describe('对照规则', () => {
  const element = (id: string, ...structure_terms: string[]): ClaimElement => ({ id, source_clause_quote: id, feature: id, structure_terms });
  const claim = (claimNo: number, ...elements: ClaimElement[]) => ({ claimNo, kind: 'independent' as const, elements });
  const compare = (structureTerms: Record<string, TermPresence>, claims: Parameters<typeof compareStructure>[1]['claims'], equivalenceRisk: string | null = null, parseState: 'elements_done' | 'not_split' | 'failed' = 'elements_done', terms: StructureTerm[] = []) =>
    compareStructure({ structureTerms, equivalenceRisk }, { parseState, claims }, terms);
  const three = [claim(1, element('A', 'a'), element('B', 'b', 'x'), element('C', 'c'))];

  it('没有的优先于须判断的，须判断的优先于未写明的；只列起决定作用的用语', () => {
    expect(compare({ a: 'no', b: 'unclear' }, three)).toMatchObject({ verdict: 'missing', claims: [{ terms: ['a'], elements: [{ id: 'A' }] }] });
    expect(compare({ a: 'yes', b: 'unclear' }, three)).toMatchObject({ verdict: 'counsel', claims: [{ terms: ['b'], elements: [{ id: 'B' }] }] });
    expect(compare({ a: 'yes', b: 'yes' }, three)).toMatchObject({ verdict: 'depends', claims: [{ terms: ['x', 'c'], elements: [{ id: 'B' }, { id: 'C' }] }] });
    expect(compare({ a: 'yes', b: 'yes', c: 'yes', x: 'yes' }, three)).toMatchObject({ verdict: 'complete', claims: [{ terms: [], elements: [] }] });
  });
  it('多条独立权利要求取风险最高的一条，不因避开一条就算避开', () => {
    expect(compare({ a: 'no', b: 'yes' }, [claim(1, element('A', 'a')), claim(7, element('B', 'b'))])).toMatchObject({ verdict: 'complete', claims: [{ claimNo: 7 }] });
  });
  it('没有技术特征可比的显示看原文，不会算成技术特征齐全；等同风险也不改变', () => {
    expect(compare({ a: 'yes' }, three, '原因', 'not_split').verdict).toBe('see_text');
    expect(compare({ a: 'yes' }, three, null, 'failed').verdict).toBe('see_text');
    expect(compare({ a: 'yes' }, []).verdict).toBe('see_text');
    expect(compare({ a: 'yes' }, [{ claimNo: 1, kind: 'independent', elements: null }]).verdict).toBe('see_text');
    expect(compare({ a: 'yes' }, [claim(1)]).verdict).toBe('see_text');
  });
  it('写了等同侵权风险的由代理人判断', () => {
    expect(compare({ a: 'no' }, three, '只差位置')).toMatchObject({ verdict: 'counsel', equivalenceRisk: '只差位置' });
  });
  it('有具体零件就有上位用语，逐层往上算；具体零件须判断的，上位用语也须判断', () => {
    const term = (id: string, ...includes: string[]): StructureTerm => ({ id, kind: '零件', name: id, synonyms: [], includes, key: true });
    const terms = [term('a', 'mid'), term('mid', 'part'), term('part', 'a')];
    const claims = [claim(1, element('A', 'a'))];
    const verdict = (own: Record<string, TermPresence>) => compare(own, claims, null, 'elements_done', terms).verdict;
    expect(verdict({ part: 'yes' })).toBe('complete');
    expect(verdict({ part: 'yes', a: 'no' })).toBe('complete');
    expect(verdict({ part: 'unclear' })).toBe('counsel');
    expect(verdict({ part: 'no' })).toBe('depends');
    expect(compare({ a: 'yes' }, [claim(1, element('P', 'part'))], null, 'elements_done', [term('a', 'part'), term('part')]).verdict).toBe('depends');
  });
  it('技术特征用了候选用语时看具体结构，不会算成缺少技术特征或技术特征齐全', () => {
    const waiting: StructureTerm = { id: 'new', kind: '零件', name: 'new', synonyms: [], includes: [], key: true, candidate: true };
    expect(compare({ a: 'yes' }, [claim(1, element('A', 'a', 'new'))], null, 'elements_done', [waiting])).toMatchObject({ verdict: 'depends', claims: [{ terms: ['new'] }] });
  });
  describe('原文写“甲或乙”', () => {
    const quoted = (id: string, quote: string, ...structure_terms: string[]): ClaimElement => ({ id, source_clause_quote: quote, feature: id, structure_terms });
    const only = (...elements: ClaimElement[]) => [claim(1, ...elements)];
    const rivet: Record<string, TermPresence> = { screw: 'no', rivet: 'yes' };

    it('用了乙、没有甲的看具体结构，写明是择一写法；写“甲和乙”的仍缺少技术特征', () => {
      const or = compare(rivet, only(quoted('A', '用螺钉或铆钉固定', 'screw', 'rivet')));
      expect(or).toMatchObject({ verdict: 'depends', claims: [{ terms: ['screw'], elements: [{ id: 'A', choice: true }] }] });
      expect(isChoice(or)).toBe(true);
      const and = compare(rivet, only(quoted('A', '用螺钉和铆钉固定', 'screw', 'rivet')));
      expect(and).toMatchObject({ verdict: 'missing', claims: [{ terms: ['screw'], elements: [{ id: 'A', choice: false }] }] });
      expect(isChoice(and)).toBe(false);
    });
    it('另一种可能没有对应用语、两种都没有的，也不判缺少', () => {
      expect(compare(rivet, only(quoted('A', 'a screw or a clip', 'screw'))).verdict).toBe('depends');
      // 两种都没有，也分不清是不是每种都有对应用语
      expect(compare({ screw: 'no', rivet: 'no' }, only(quoted('A', 'a screw or a rivet', 'screw', 'rivet'))).verdict).toBe('depends');
    });
    it('别的技术特征另外明确要求甲，或缺少的是别的技术特征，仍判缺少，只列起决定作用的技术特征', () => {
      const choice = quoted('A', 'a screw or a rivet', 'screw', 'rivet');
      expect(compare(rivet, only(choice, quoted('B', 'the screw is hollow', 'screw')))).toMatchObject({ verdict: 'missing', claims: [{ elements: [{ id: 'B' }] }] });
      expect(compare({ ...rivet, lid: 'no' }, only(choice, quoted('B', 'a lid', 'lid')))).toMatchObject({ verdict: 'missing', claims: [{ terms: ['lid'], elements: [{ id: 'B' }] }] });
    });
    it('别的技术特征要求甲的一种具体零件，也算明确要求甲', () => {
      const term = (id: string, ...includes: string[]): StructureTerm => ({ id, kind: '零件', name: id, synonyms: [], includes, key: true });
      const own = [term('screw', 'hollow'), term('hollow'), term('rivet')];
      const claims = only(quoted('A', 'a screw or a rivet', 'screw', 'rivet'), quoted('B', 'the hollow screw is locked', 'hollow'));
      expect(compare(rivet, claims, null, 'elements_done', own)).toMatchObject({ verdict: 'missing', claims: [{ terms: ['screw'], elements: [{ id: 'B' }] }] });
    });
    it('须判断的仍由代理人判断，两种都有的仍是技术特征齐全', () => {
      const choice = only(quoted('A', 'a screw or a rivet', 'screw', 'rivet'));
      expect(compare({ screw: 'no', rivet: 'unclear' }, choice).verdict).toBe('counsel');
      expect(compare({ screw: 'yes', rivet: 'yes' }, choice).verdict).toBe('complete');
    });
    it.each<[string, string[], number[]]>([
      ['三种拆成三个技术特征', ['a leaf;', 'a screw,', 'a rivet,', 'or a clip;', 'a lid'], [1, 2, 3]],
      ['中文顿号', ['页板；', '螺钉、', '铆钉、', '或卡扣；', '盖'], [1, 2, 3]],
      ['或字留在前一个的末尾', ['a leaf;', 'a screw or', 'a rivet;', 'a lid'], [1, 2]],
      ['三种，或字在中间那个的末尾', ['a leaf;', 'a screw,', 'a rivet, or', 'a clip;', 'a lid'], [1, 2, 3]],
      ['三种，或字在最后一个的中间', ['页板；', '螺钉、', '铆钉或卡扣；', '盖'], [1, 2]],
      ['用分号隔开', ['the pin being fixed by', 'a screw;', 'a rivet;', 'or a clip;'], [1, 2, 3]],
      ['日文', ['ねじ、または', 'リベットと、', '蓋と'], [0, 1]],
      ['和/或', ['螺钉，', '和/或铆钉'], [0, 1]],
      ['and/or', ['a screw,', 'and/or a rivet'], [0, 1]],
      ['あるいは', ['ねじ、', 'あるいはリベット'], [0, 1]],
      ['거나', ['나사로 고정되거나', '리벳으로 고정되는'], [0, 1]],
      ['soit', ['soit une vis,', 'soit un rivet'], [0, 1]],
      ['oder', ['eine Schraube', 'oder ein Niet'], [0, 1]],
      ['中文写在最后', ['页板；', '螺钉、', '铆钉中的至少一种'], [1, 2]],
      ['日文写在最后', ['ねじと、', 'リベットのいずれか'], [0, 1]],
      ['韩文写在最后', ['나사,', '리벳 중 적어도 하나'], [0, 1]],
      ['写在最后，几种在同一个里', ['页板、', '螺钉和铆钉中的至少一种'], [1]],
      ['至少一个后面列出几种', ['a leaf;', 'at least one of:', 'a screw;', 'a rivet;', 'and a clip;', 'a lid'], [1, 2, 3, 4]],
      ['清单开头与第一项在一起', ['a base comprising at least one of: a screw;', 'a bolt;', 'and a rivet;', 'a lid;'], [0, 1, 2]],
      ['清单开头与前两项在一起', ['at least one of: a screw; a bolt;', 'a clip;', 'and a rivet;', 'a lid;'], [0, 1, 2]],
      ['中文清单开头与第一项在一起', ['连接件选自以下至少一种：螺钉；', '螺栓；', '和铆钉；', '页板；'], [0, 1, 2]],
      ['清单开头没有冒号', ['the pin is selected from a screw,', 'a bolt,', 'and a rivet;', 'a lid;'], [0, 1, 2]],
      ['一起写完的清单不往后算', ['at least one of: a screw, a bolt, and a rivet;', 'a lid;', 'a spring;'], [0]],
      ['只写两种的也不往后算', ['at least one of a screw or a rivet;', 'a lid;', 'a spring;'], [0]],
      ['说的是一组里的一个，不往后算', ['a spring on any one of the leaves;', 'a lid;', 'a pin;'], [0]],
      ['一对中的一个，不往后算', ['a spring on one of a pair of leaves;', 'a lid;', 'a pin;'], [0]],
      ['几种的最后一个前面写着 and', ['at least one of:', 'a screw;', 'a rivet; and', 'a clip;', 'a lid'], [0, 1, 2, 3]],
      ['几种写在同一个里就结束', ['the pin having at least one of:', 'a tapered end and a pressed end;', 'a lid;', 'a spring'], [0, 1]],
      ['选自后面没有冒号', ['所述紧固件选自', '螺钉、', '铆钉、', '和卡扣；', '盖'], [0, 1, 2, 3]],
      ['the group consisting of', ['selected from the group consisting of', 'a screw,', 'a rivet,', 'and a clip;', 'a lid'], [0, 1, 2, 3]],
      ['总起里的或字不带上后面的技术特征', ['A method or device comprising:', 'a screw;', 'a rivet'], [0]],
      ['总起以下列部件结尾', ['一种铰链或合页，包括以下部件：', '页板；', '销轴；', '盖'], [0]],
      ['consisting of', ['A hinge or joint consisting of:', 'a leaf;', 'a pin'], [0]],
      ['前面有必需的部件', ['two leaves,', 'a pin joining the leaves,', 'the pin having a tapered end', 'or a pressed end'], [2, 3]],
      ['日文前面有必需的部件', ['二枚の羽根と、', '軸と、', 'ねじと、', 'またはリベットと、'], [2, 3]],
      ['并列的不算', ['a leaf,', 'a screw,', 'and a rivet for the door orifice'], []],
      ['只说数量的不算', ['at least one bearing;', 'one or more screws;', '至少一个轴承；', '一个或多个螺钉；', '少なくとも1つの軸受；', '1つ又は複数のねじ；', '적어도 하나의 베어링；', 'mindestens ein Lager;', 'une ou plusieurs vis', '螺钉中的至少一部分', 'ねじの少なくとも一部'], []],
      ['“与之一起”“与之一一对应”不算', ['且能够与之一起转动；', '與之一體旋轉', '并与之一一对应；'], []],
      ['真正的之一仍算', ['螺钉、铆钉之一', '与下列部件之一连接', '其中之一起作用'], [0, 1, 2]],
      ['one or more of 是择一', ['a leaf;', 'one or more of a screw and a rivet'], [1]],
    ])('%s', (_, quotes, expected) => {
      const elements = quotes.map((q, i) => quoted(String(i), q));
      expect([...choicesIn(elements)].map((e) => Number(e.id)).sort()).toEqual(expected);
    });
    it('清单开头与第一项切开或写在一起，结论一样', () => {
      const all = { screw: 'yes', rivet: 'no', clip: 'yes' } as const;
      const cut = only(quoted('A', 'a base comprising at least one of:', 'screw'), quoted('B', 'a screw;', 'screw'), quoted('C', 'a rivet;', 'rivet'), quoted('D', 'and a clip.', 'clip'));
      const joined = only(quoted('A', 'a base comprising at least one of: a screw;', 'screw'), quoted('C', 'a rivet;', 'rivet'), quoted('D', 'and a clip.', 'clip'));
      expect([compare(all, cut).verdict, compare(all, joined).verdict]).toEqual(['depends', 'depends']);
    });
    it('演示用的两件虚构专利：只差“或”与“和”，结果不同', () => {
      const root = mkdtempSync(join(tmpdir(), 'mech-choice-'));
      try {
        for (const from of [DEMO, join(REPO, 'tests/fixtures/choice')]) cpSync(from, root, { recursive: true });
        const library = readLibrary(root);
        expect(checkLibrary(library).filter((i) => i.level === 'error')).toEqual([]);
        expect(computed(library, '光轴销压入一片页板', 'US90000011')).toMatchObject({ verdict: 'depends', why: '锥度端部', quoted: true });
        expect(computed(library, '光轴销压入一片页板', 'GB9000012.3')).toMatchObject({ verdict: 'missing', why: '锥度端部', quoted: true });
        const page = renderPages(library).find((p) => p.slug === 'slot/demo-hinge/pin_joint')!.body;
        expect(page.split('\n').filter((l) => l.includes('US9000011B2') && l.includes('看具体结构')).join()).toContain('原文是择一写法');
        expect(page.split('\n').filter((l) => l.includes('GB9000012B')).join()).not.toContain('原文是择一写法');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
  it('没有参与判断的权利要求单独列出', () => {
    expect(compare({ a: 'no' }, [...three, { claimNo: 4, kind: 'cross_reference', elements: null }, { claimNo: 5, kind: 'to_confirm', elements: null }, { claimNo: 6, kind: 'dependent', elements: null }]).notCompared).toEqual([4, 5]);
  });
});
