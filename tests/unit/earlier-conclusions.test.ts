// 重新处理时，新结论与以前的怎么对应：一条旧结论只由一条新结论占用，拿不准的交给人
import { describe, expect, it } from 'vitest';
import { type Earlier, type Fresh, settle } from '../../packages/wiki-compiler/src/ingest/earlier-conclusions.ts';
import { keyOf } from '../../packages/wiki-compiler/src/ingest/split-document.ts';

type Content = Fresh['record'];
const TEXT = 'Wear limit is 0.2 mm or 0.3 mm, demo hinge.';
const content = (statement: string, value?: number): Content => ({ kind: 'mechanism', statement, credibility: '示例', sources: ['REF-001#第 1 页'], ...(value === undefined ? {} : { metric: '示例限值', value, unit: 'mm' }) });
const fresh = (id: number, record: Content, more: Partial<Fresh> = {}): Fresh => ({ id, batch: 1, record, quotes: [{ page: 1, where: '第 1 页', text: TEXT }], sameAs: null, ...more });
const old = (id: number, state: 'free' | 'kept' | 'open' | 'dropped', record: Content, more: Record<string, unknown> = {}): Earlier => ({
  state: state === 'dropped' ? 'kept' : state, record, keys: new Set([keyOf({ record })]),
  row: { ...fresh(id, record), dropped: state === 'dropped', open: state === 'open', edited: false, replaces: null, reviewItemId: null, ...more } as unknown as Earlier['row'],
  ...(state === 'free' || state === 'kept' ? { entry: { recordId: `DK-${id}`, where: 'x.yaml' } } : {}),
});
const run = (earlier: Earlier[], good: Fresh[], bad: Fresh[] = []) => {
  const outcomes = settle([...good.map((row) => ({ row, failed: false })), ...bad.map((row) => ({ row, failed: true }))], earlier);
  return [...good, ...bad].map((r) => { const o = outcomes.get(r.id)!; return [o.as, ...('old' in o ? [o.old.row.id] : []), ...('replaces' in o ? [o.replaces] : [])]; });
};

describe('一条旧结论只由一条新结论占用', () => {
  it('没有人动过的：先换掉的占用，说的仍是它的交给人，另外的一条照常收录', () => {
    expect(run([old(1, 'free', content('磨损不宜超过 0.2 mm', 0.2))], [
      fresh(11, content('磨损最多为 0.2 mm', 0.2), { sameAs: 1 }),
      fresh(12, content('磨损应小于 0.2 mm', 0.2), { sameAs: 1 }),
    ])).toEqual([['replaces', 1], ['doubtful', 1]]);
    expect(run([old(1, 'free', content('磨损加快'))], [fresh(11, content('磨损会更快'), { sameAs: 1 }), fresh(12, content('噪声会变大'), { sameAs: 1 })])).toEqual([['replaces', 1], ['new']]);
  });
  it('已经换掉的一条，数值不同的另一条交给人，修改时不会盖掉刚换上的', () => {
    expect(run([old(1, 'free', content('磨损不宜超过 0.2 mm', 0.2))], [
      fresh(11, content('磨损最多为 0.3 mm', 0.3), { sameAs: 1 }), fresh(12, content('磨损最多为 0.2 mm', 0.2), { sameAs: 1 }),
    ])).toEqual([['doubtful', 1], ['replaces', 1]]);
  });
  it('待处理的一条关闭以后，没有通过的另一条不覆盖它', () => {
    expect(run([old(1, 'open', content('磨损不宜超过 0.2', 0.2))], [fresh(11, content('磨损最多为 0.2 mm', 0.2), { sameAs: 1 })], [fresh(12, content('磨损应小于 0.2 mm', 0.2), { sameAs: 1 })])).toEqual([['closes', 1], ['new']]);
  });
  it('不收录的再有几条与它相同都不计入', () => {
    expect(run([old(1, 'dropped', content('磨损不宜超过 0.2 mm', 0.2))], [
      fresh(11, content('磨损不宜超过 0.2 mm', 0.2)), fresh(12, content('磨损最多为 0.2 mm', 0.2)),
    ], [fresh(13, content('磨损应小于 0.2 mm', 0.2))])).toEqual([['repeated', 1], ['repeated', 1], ['repeated', 1]]);
  });
});

describe('拿不准的交给人', () => {
  it('说是不收录的一条而数值不同；多写了数值的不自动换掉已发布的', () => {
    expect(run([old(1, 'dropped', content('磨损不宜超过 0.2 mm', 0.2))], [fresh(11, content('磨损不宜超过 0.3 mm', 0.3), { sameAs: 1 })])).toEqual([['doubtful', 1]]);
    expect(run([old(1, 'free', content('磨损不宜超过 0.2 mm', 0.2))], [fresh(11, content('磨损不宜超过 0.2 mm，最多 0.3 mm', 0.2), { sameAs: 1 })])).toEqual([['doubtful', 1, 'DK-1']]);
  });
  it('已发布的又得出一次，另有一条说是它而类型或所引的原文不同', () => {
    const one = content('磨损不宜超过 0.2 mm', 0.2);
    const elsewhere = { quotes: [{ page: 1, where: '第 1 页', text: 'Another sentence says 0.2 mm.' }] };
    expect(run([old(1, 'free', one)], [fresh(11, one), fresh(12, { ...content('磨损最多为 0.2 mm', 0.2), kind: 'material' }, { sameAs: 1 }), fresh(13, content('磨损应小于 0.2 mm', 0.2), { sameAs: 1, ...elsewhere })]))
      .toEqual([['repeated', 1], ['doubtful', 1, 'DK-1'], ['doubtful', 1, 'DK-1']]);
  });
  it('待处理的一条已经由一条关闭，又有一条说是它、数值也相同', () => {
    expect(run([old(1, 'open', content('磨损不宜超过 0.2', 0.2))], [fresh(11, content('磨损最多为 0.2 mm', 0.2), { sameAs: 1 }), fresh(12, content('磨损应小于 0.2 mm', 0.2), { sameAs: 1 })])).toEqual([['closes', 1], ['doubtful', 1]]);
  });
  it('以前没有通过的这次通过了，又与已发布的分不清：换成新的内容，仍由人决定', () => {
    expect(run([old(1, 'free', content('磨损加快')), old(2, 'open', content('噪声变大'))], [fresh(11, content('噪声明显增加'), { sameAs: 2 })])).toEqual([['updates', 2]]);
  });
  it('正在问人要不要换掉已发布的，不会被别的内容覆盖或关闭', () => {
    const earlier = [old(1, 'free', content('磨损不宜超过 0.2 mm', 0.2)), old(2, 'open', content('磨损不宜超过 0.3 mm', 0.3), { replaces: 'DK-1' })];
    expect(run(earlier, [fresh(11, content('磨损最多为 0.3 mm', 0.3), { sameAs: 1 })], [fresh(12, content('磨损应小于 0.4 mm', 0.4), { sameAs: 2 })])).toEqual([['repeated', 2], ['new']]);
  });
  it('类型不同，或都没有数值而用字不接近的，没有通过时不当作同一条', () => {
    const earlier = [old(1, 'open', content('磨损加快'))];
    expect(run(earlier, [], [fresh(11, { ...content('磨损加快'), kind: 'material' }), fresh(12, content('噪声变大'))])).toEqual([['new'], ['new']]);
  });
});
