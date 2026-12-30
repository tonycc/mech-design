import { expect, it } from 'vitest';
import { type Candidate, groupCandidates, waitsForTerms } from '../../packages/web/src/lib/terms.ts';

const source = (familyId: string, publication: string) => ({ docId: `${publication}-doc`, claimNo: 1, publication, familyId, title: `${familyId} 合页`, doubts: [] });
const candidate = (id: string, name: string, kind: Candidate['kind'], change: Partial<Candidate> = {}): Candidate => ({ id, name, kind, domainId: 'demo-hinge', domain: '合页', sources: [], documents: [], targets: [], ...change });
const list = [
  candidate('a', '销帽', '零件', { sources: [source('F1', 'US1B2'), { ...source('F1', 'US1B2'), claimNo: 2 }, source('F1', 'KR1B1'), source('F2', 'US2B2')] }),
  candidate('b', '销帽套住销轴', '连接', { sources: [source('F1', 'US1B2')] }),
  candidate('c', '油杯', '零件', { documents: [{ recordId: 'DK-1', refId: 'REF-1', title: '手册', label: 'REF-1 第 1 页' }] }),
  candidate('d', '没人用的', '零件'),
  candidate('e', '销盖', '零件', { sources: [source('F1', 'KR1B1')] }),
];
const shown = (q: Parameters<typeof groupCandidates>[1]) => { const { total, groups } = groupCandidates(list, q); return [total, Object.fromEntries(groups.map((g) => [g.name, g.rows.map((r) => r.term.id).join()]))]; };

it('按专利家族和文档归拢，几处用到的各处都列，总数不重复算', () => {
  expect(shown({})).toEqual([5, { 'F1 合页': 'a,b,e', 'F2 合页': 'a', 'REF-1 手册': 'c', 没有专利或文档用到: 'd' }]);
});
it('来源只列这一处的', () => {
  const { groups } = groupCandidates(list, {});
  expect(groups.map((g) => g.rows[0]!).map((r) => [...r.sources.map((s) => s.publication), ...r.documents.map((d) => d.refId)])).toEqual([['US1B2', 'KR1B1'], ['US2B2'], ['REF-1'], []]);
});
it('按叫法找到的各处都列，按专利号找到的列出整个家族', () => {
  expect(shown({ q: '销帽' })).toEqual([2, { 'F1 合页': 'a,b', 'F2 合页': 'a' }]);
  expect(shown({ q: 'us1b2' })).toEqual([3, { 'F1 合页': 'a,b,e' }]);
  expect(shown({ q: 'ref-1' })).toEqual([1, { 'REF-1 手册': 'c' }]);
  expect(shown({ q: '查不到' })).toEqual([0, {}]);
});
it('按类型和品类筛选', () => {
  expect(shown({ kind: '连接' })).toEqual([1, { 'F1 合页': 'b' }]);
  expect(shown({ domain: 'other' })).toEqual([0, {}]);
});
it('只有因候选用语得出“看具体结构”的，才需要去处理', () => {
  const comparison = (verdict: 'depends' | 'missing', terms: string[], equivalenceRisk?: string) => ({ verdict, claims: [{ claimNo: 1, terms, elements: [] }], notCompared: [], ...(equivalenceRisk ? { equivalenceRisk } : {}) });
  const waits = (...x: Parameters<typeof comparison>) => waitsForTerms(comparison(...x), (id) => id === 'a');
  expect([waits('depends', ['x', 'a']), waits('depends', ['x']), waits('missing', ['a']), waits('depends', ['a'], '可能等同')]).toEqual([true, false, false, false]);
});
