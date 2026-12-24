import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type ClaimElement, compareStructure, type StructureTerm, type TermPresence } from '@mech-design/shared';
import { type Library, readLibrary } from '@mech-design/wiki-compiler';
import { DEMO, REPO } from '../library.ts';

// 确认过的原型里写着每种结构对每件专利的结果，程序算出的须逐格相同
const html = readFileSync(join(REPO, 'docs/prototypes/knowledge-portal.html'), 'utf8');
const prototype: any[] = JSON.parse(/<script id="data" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!);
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

describe.each([['fishing-reel-gear', REPO, 6, 36], ['demo-hinge', DEMO, 3, 6]] as const)('%s 的结构结果与原型一致', (domain, root, structures, cells) => {
  const library = readLibrary(root);
  const { schemes } = prototype.find((d) => d.id === domain);
  const table: [string, string, any][] = schemes.flatMap((s: any) => Object.entries<any>(s.cells).map(([doc, cell]) => [s.name, doc, cell]));
  it('没有多出或缺少的结构', () => {
    expect(library.knowledge.filter((k) => k.record.kind === 'structure').map((k) => k.record.statement).sort()).toEqual(schemes.map((s: any) => s.name).sort());
    expect([schemes.length, table.length]).toEqual([structures, cells]);
  });
  it.each(table)('%s / %s', (name, doc, cell) => {
    expect(computed(library, name, doc)).toEqual({ verdict: CODE[cell.v], elements: cell.els ?? [], why: cell.why ?? '', quoted: true });
  });
  it.each<[string, any]>(schemes.map((s: any) => [s.name, s]))('%s 的部位和相关记录', (name, s) => {
    const { record } = library.knowledge.find((k) => k.record.statement === name && k.record.kind === 'structure')!;
    expect([record.applies_to!.component_slots, record.related_records]).toEqual([s.slots, [...s.k, ...s.fm]]);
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
  it('没有要件可比的显示看原文，不会算成要件齐全；等同风险也不改变', () => {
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
  it('要件用了候选用语时看具体结构，不会算成缺少要件或要件齐全', () => {
    const waiting: StructureTerm = { id: 'new', kind: '零件', name: 'new', synonyms: [], includes: [], key: true, candidate: true };
    expect(compare({ a: 'yes' }, [claim(1, element('A', 'a', 'new'))], null, 'elements_done', [waiting])).toMatchObject({ verdict: 'depends', claims: [{ terms: ['new'] }] });
  });
  it('没有参与判断的权利要求单独列出', () => {
    expect(compare({ a: 'no' }, [...three, { claimNo: 4, kind: 'cross_reference', elements: null }, { claimNo: 5, kind: 'to_confirm', elements: null }, { claimNo: 6, kind: 'dependent', elements: null }]).notCompared).toEqual([4, 5]);
  });
});
