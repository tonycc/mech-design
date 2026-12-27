// 重新处理时，新结论与以前的怎么对应：完全相同的不收录，很确定的才自动换掉，其余交给人
import { describe, expect, it } from 'vitest';
import { addedTo, type Earlier, type Fresh, knownOf, reasonFor, settle } from '../../packages/wiki-compiler/src/ingest/earlier-conclusions.ts';
import { findRepeats, keyOf, samePlace } from '../../packages/wiki-compiler/src/ingest/split-document.ts';

type Content = Fresh['record'];
type State = 'free' | 'kept' | 'open' | 'dropped' | 'deleted';
const content = (statement: string, value?: number, unit = 'mm', metric = '示例限值'): Content => ({ kind: 'mechanism', statement, credibility: '示例', sources: ['REF-001#第 1 页'], ...(value === undefined ? {} : { metric, value, unit }) });
const from = (text: string, page = 1) => ({ quotes: [{ page, where: `第 ${page} 页`, text }] });
const SENTENCE = from('Wear limit is 0.2 mm or 0.3 mm, demo hinge.');
const ELSEWHERE = from('Another remark about something else entirely.');
const fresh = (id: number, record: Content, more: Partial<Fresh> = {}): Fresh => ({ id, batch: 1, record, ...SENTENCE, sameAs: null, ...more });
const old = (id: number, state: State, record: Content, more: Partial<Fresh> = {}): Earlier => ({
  state: state === 'dropped' || state === 'deleted' ? 'kept' : state, record, keys: new Set([keyOf({ record })]),
  row: { ...fresh(id, record, more), dropped: state === 'dropped', open: state === 'open', edited: false } as unknown as Earlier['row'],
  ...(state === 'free' || state === 'kept' ? { entry: { recordId: `DK-${id}`, where: 'x.yaml' } } : {}),
});
/** 每条的结果；交给人的给出相关的旧结论，最相关的在前 */
const run = (earlier: Earlier[], good: Fresh[], bad: Fresh[] = []) => {
  const outcomes = settle([...good.map((row) => ({ row, failed: false })), ...bad.map((row) => ({ row, failed: true }))], earlier);
  return [...good, ...bad].map(({ id }) => { const o = outcomes.get(id)!; return o.as === 'replaces' ? `换掉 ${o.old.row.id}` : o.as === 'asks' ? `问 ${o.related.map((e) => e.row.id).join()}` : o.as === 'new' ? '新的' : '相同'; });
};
const O = content('磨损不宜超过 0.2 mm', 0.2);
const O2 = content('磨损最多为 0.2 mm', 0.2);
const O3 = content('磨损最多为 0.3 mm', 0.3);
const A = content('间隙变大使磨损加快');
const A2 = content('磨损随间隙增大而加剧');

describe('自动换掉', () => {
  const change = (record: Content, more: Partial<Fresh> = {}) => run([old(1, 'free', O)], [fresh(11, record, { sameAs: 1, ...more })]);
  it('复核指出、没有人动过，出处、类型、指标和全部数量都相同才换', () => {
    expect(change(O2)).toEqual(['换掉 1']);
    expect(run([old(1, 'free', A)], [fresh(11, A2, { sameAs: 1 })])).toEqual(['换掉 1']);
  });
  it('有一样不同就交给人', () => {
    for (const x of [O3, { ...O2, kind: 'material' as const }, { ...O2, metric: '别的限值' }, { ...O2, unit: 'N' }, content('磨损最多为 0.2 mm'), content('磨损最多为 0.2 mm，不超过 0.3 mm', 0.2),
      { ...O2, conditions: '载荷不超过 5 N' }, { ...O2, required_measure: '每 100 h 润滑' }]) expect(change(x)).toEqual(['问 1']);
    expect(change(O2, ELSEWHERE)).toEqual(['问 1']);
    expect(change(O2, { sameAs: null })).toEqual(['问 1']);
    for (const state of ['kept', 'open', 'dropped', 'deleted'] as const) expect(run([old(1, state, O)], [fresh(11, O2, { sameAs: 1 })])).toEqual(['问 1']);
    expect(run([old(1, 'free', O)], [], [fresh(11, O2, { sameAs: 1 })])).toEqual(['问 1']);
  });
  it('只有牌号不同的不换，也不算重复', () => {
    const [x, y] = ['7075-T6', '7050-T6'].map((g) => content(`用 ${g} 时磨损最多为 0.2 mm`, 0.2)) as [Content, Content];
    expect(run([old(1, 'free', x)], [fresh(11, y, { sameAs: 1 })])).toEqual(['问 1']);
    expect(run([old(1, 'free', x)], [fresh(11, content('磨损不宜超过 0.2 mm（用 7075-T6 时）', 0.2), { sameAs: 1 })])).toEqual(['换掉 1']);
  });
  it('有两条都能换，或原来的又得出一次：一条也不换', () => {
    expect(run([old(1, 'free', O)], [fresh(11, O2, { sameAs: 1 }), fresh(12, content('磨损须小于 0.2 mm', 0.2), { sameAs: 1 })])).toEqual(['问 1', '问 1']);
    expect(run([old(1, 'free', O)], [fresh(11, O), fresh(12, O2, { sameAs: 1 })])).toEqual(['相同', '问 1']);
  });
});

describe('第一轮评审的输入', () => {
  it.each<[string, Earlier[], Fresh[], Fresh[], string[]]>([
    ['1 原来的又得出一次，数值不同的一条指向它；不收录过的数值换了说法', [old(1, 'free', O), old(2, 'dropped', content('磨损不宜超过 0.3 mm', 0.3))], [fresh(11, O), fresh(12, O3, { sameAs: 1 })], [], ['相同', '问 1,2']],
    ['2 另一批换了说法', [old(1, 'kept', O)], [fresh(11, O), fresh(12, O2, { batch: 5 })], [], ['相同', '问 1']],
    ['3 待处理里数值写错的，这次改对了', [old(1, 'open', content('磨损不宜超过 2 mm', 2))], [fresh(11, O, { sameAs: 1 })], [], ['问 1']],
    ['4 同一处的一条通过、一条没有通过', [old(1, 'free', A), old(2, 'open', A2)], [fresh(11, content('磨损会更快'))], [fresh(12, { ...content('引起断齿'), kind: 'failure_mode' })], ['问 1,2', '问 1,2']],
    ['6 引文都没有对上原文', [old(1, 'dropped', O, from('Wear limit would be 0.2 mm', 0))], [], [fresh(11, O2, from('Wear limit should be 0.2 mm', 0))], ['问 1']],
    ['7 不支持、引自别处，复核指出了编号', [old(1, 'dropped', A)], [], [fresh(11, A2, { sameAs: 1, ...ELSEWHERE })], ['问 1']],
    ['8 同一句里类型不同、没有通过', [old(1, 'dropped', A)], [], [fresh(11, { ...content('引起断齿'), kind: 'failure_mode' })], ['问 1']],
    ['9 不收录过的换了说法，复核没有认出来', [old(1, 'free', O), old(2, 'dropped', content('磨损宜控制在 0.2 mm 内', 0.2))], [fresh(11, O), fresh(12, O2)], [], ['相同', '问 1,2']],
    ['11 复核指出的在前，用字更接近的在后', [old(1, 'open', content('甲处不大于 0.2 mm', 0.2)), old(2, 'open', content('乙处的限值为 0.2 mm', 0.2))], [], [fresh(11, content('丙处的限值为 0.2 mm', 0.2), { sameAs: 1 })], ['问 1,2']],
  ])('%s', (_, earlier, good, bad, expected) => expect(run(earlier, good, bad)).toEqual(expected));
});

describe('第二轮评审的输入', () => {
  it.each<[string, Earlier[], Fresh[], Fresh[], string[]]>([
    ['1 正等人决定的又原样得出', [old(1, 'free', O2), old(2, 'open', O3)], [fresh(11, O2), fresh(12, O3, { sameAs: 2 })], [], ['相同', '相同']],
    ['1 没有数值的', [old(1, 'free', A), old(2, 'open', A2)], [fresh(11, A), fresh(12, A2)], [], ['相同', '相同']],
    ['2 两条数值矛盾的都指向同一条待处理', [old(1, 'open', content('磨损限值为 2 mm', 2))], [fresh(11, O, { sameAs: 1 }), fresh(12, O3, { sameAs: 1 })], [], ['问 1', '问 1']],
    ['3 单位不同的两个量', [old(1, 'open', content('行程为 5 mm', 5)), old(2, 'dropped', content('行程为 5 mm', 5, 'mm', '行程'))], [fresh(11, content('载荷为 5 N', 5, 'N'))], [fresh(12, content('载荷是 5 N', 5, 'N'))], ['问 1,2', '问 1,2']],
    ['4 数值相同的两件事', [old(1, 'open', content('轴径限值为 10 mm', 10, 'mm', '轴径'))], [fresh(11, content('孔径限值为 10 mm', 10, 'mm', '孔径'))], [], ['问 1']],
    ['5 与已核对的数值不同，复核没有认出来', [old(1, 'kept', O)], [fresh(11, content('磨损不宜超过 0.3 mm', 0.3))], [], ['问 1']],
    ['6 不收录或删掉的又原样得出，另有一条换了说法', [old(1, 'dropped', A), old(2, 'deleted', content('噪声变大'))], [fresh(11, A), fresh(12, A2), fresh(13, content('噪声变大'))], [], ['相同', '问 1,2', '相同']],
    ['7 另一批换了说法，没有数值', [old(1, 'kept', A)], [fresh(11, A), fresh(12, A2, { batch: 5 })], [], ['相同', '问 1']],
    ['8 没有通过、数值不同，指向不收录或已发布的', [old(1, 'dropped', content('磨损限值为 2 mm', 2)), old(2, 'free', O3, ELSEWHERE)], [], [fresh(11, O, { sameAs: 1 }), fresh(12, O2, { sameAs: 2 })], ['问 1', '问 2,1']],
    ['9 类型不同又引自别处，误指向已核对的', [old(1, 'kept', A)], [fresh(11, { ...content('软钢磨损更快，宜改用淬火钢'), kind: 'material' }, { sameAs: 1, ...ELSEWHERE })], [], ['问 1']],
    ['10 几条数值不同的都指向同一条已发布的', [old(1, 'free', O)], [fresh(11, O3, { sameAs: 1 }), fresh(12, content('磨损最多为 0.4 mm', 0.4), { sameAs: 1 })], [], ['问 1', '问 1']],
  ])('%s', (_, earlier, good, bad, expected) => expect(run(earlier, good, bad)).toEqual(expected));
});

it('与以前的无关的照常：引自别处、不相邻的批次', () => {
  expect(run([old(1, 'kept', O), old(2, 'open', O3, from('Wear limit would be 0.3 mm', 0))], [fresh(11, content('噪声变大'), ELSEWHERE), fresh(12, content('磨损最多为 0.3 mm。', 0.31), { batch: 20, ...from('Wear limit could be 0.3 mm', 20) })])).toEqual(['新的', '新的']);
});

describe('第三轮评审的输入', () => {
  it('没有写明结论的不算完全相同，交给人', () => {
    const empty = (value?: number) => content('', value);
    expect(run([old(1, 'open', empty())], [], [fresh(11, empty()), fresh(12, empty(), ELSEWHERE)])).toEqual(['问 1', '新的']);
    expect(run([old(1, 'open', empty(0.2))], [], [fresh(11, empty(0.2))])).toEqual(['问 1']);
    expect(reasonFor([old(1, 'open', empty())], (e) => ({ record: e.record, reviewed: false, disabled: false }), '没有写明结论')).toBe('没有写明结论。相关的旧结论：在待处理里的一条，没有写明结论');
  });

  it('给复核对照的总是带上以前指出的那一条，不管现在引的是哪一页、有多少条更相近的', () => {
    const many = Array.from({ length: 40 }, (_, i) => old(i + 2, 'kept', O2, from('Wear limit is 0.2 mm', 3)));
    const list = (sameAs: number | null) => knownOf([old(1, 'dropped', A), ...many], [fresh(11, O2, { sameAs, ...from('Wear limit is 0.2 mm', 3) })]).map((k) => k.id);
    expect(list(1)).toContain('D1');
    expect(list(null)).not.toContain('D1');
    expect(new Set(list(5)).size).toBe(list(5).length);
  });

  it('换掉时留住的只有比当初拆出的多出来的', () => {
    const own = { ...O, applies_to: { component_slots: ['a'], architectures: ['x'] }, symptom_tags: ['p'] };
    const now = { ...own, sources: [...own.sources!, 'US90000001#1'], applies_to: { component_slots: ['a', 'b'], architectures: ['x', 'y'] }, symptom_tags: ['p', 'q'], sub_architecture: 'z' };
    expect(addedTo(now, [own], {})).toEqual({ sources: ['US90000001#1'], component_slots: ['b'], architectures: ['y'], symptom_tags: ['q'], sub_architecture: 'z' });
    // 核对时去掉过的、和核对后补上的都是模型写的
    expect(addedTo(now, [own, now], {})).toEqual({ sources: [], component_slots: [], architectures: [], symptom_tags: [] });
    // 只加了结构、换上的又没有部位：没有部位写不了结构，部位一并留住
    expect(addedTo({ ...own, applies_to: { component_slots: ['a'], architectures: ['x', 'y'] } }, [own], {})).toMatchObject({ component_slots: ['a'], architectures: ['y'] });
    expect(addedTo({ ...own, applies_to: { component_slots: ['a'], architectures: ['x', 'y'] } }, [own], own)).toMatchObject({ component_slots: [], architectures: ['y'] });
  });
});

describe('两段引文有部分重叠', () => {
  /** 结论用字不接近、复核也没有指出，只看引文 */
  const near = (a: string, b: string, page = 1) => run([old(1, 'free', O, from(a))], [fresh(11, content('噪声变大'), from(b, page))])[0];
  const NEAR = '问 1';
  it.each([
    ['一段的结尾是另一段的开头，英文 16 个字母', 'Alpha beta gamma 1234567890abcdef', '1234567890 abcdef delta epsilon', NEAR],
    ['少一个字母', 'Alpha beta gamma 234567890abcdef', '234567890 abcdef delta epsilon', '新的'],
    ['中文 8 个字', '前面写了别的，销轴磨损以后下垂', '销轴磨损以后下垂，后面另有说明', NEAR],
    ['少一个字', '前面写了别的，轴磨损以后下垂', '轴磨损以后下垂，后面另有说明', '新的'],
    ['中间有共同的片段，英文 40 个字母', 'One: abcdefghij klmnopqrst uvwxyz1234 567890ABCD; end', 'Two, abcdefghijklmnopqrstuvwxyz1234567890ABCD, more', NEAR],
    ['少一个字母', 'One: abcdefghij klmnopqrst uvwxyz1234 567890ABC; end', 'Two, abcdefghijklmnopqrstuvwxyz1234567890ABC, more', '新的'],
    ['中文 20 个字', '甲：销轴与页板之间的间隙变大以后磨损明显加快；完', '乙，销轴与页板之间的间隙变大以后磨损明显加快，另', NEAR],
    ['少一个字', '甲：销轴与页板之间的间隙变大以后磨损明显加；完', '乙，销轴与页板之间的间隙变大以后磨损明显加，另', '新的'],
    ['只有常见的短语相同', 'The clearance between the pin and the leaf is small.', 'Grease the clearance between the pin and hole.', '新的'],
  ])('%s', (_, a, b, expected) => {
    expect(near(a, b)).toBe(expected);
    expect(near(b, a)).toBe(expected);
    expect(near(a, b, 2)).toBe('新的');
  });

  it('只用来认定有关：不因此自动换掉，也不改变前后两批查重的结果', () => {
    const [a, b] = [from('Alpha beta gamma 1234567890abcdef'), from('1234567890 abcdef delta epsilon')];
    expect(run([old(1, 'free', O, a)], [fresh(11, O2, { sameAs: 1, ...b })])).toEqual(['问 1']);
    const row = (id: number, batch: number, record: Content, at: typeof a) => ({ id, batch, record, ...at, reason: null, settled: false });
    expect(findRepeats([row(1, 1, O, a as never), row(2, 5, O2, b as never)] as never)).toEqual({ drop: [], doubtful: new Map() });
  });
});

it('理由写明是哪一条、现在的状态和内容；没有通过检查的保留检查的理由', () => {
  const now = (e: Earlier) => ({ record: e.record, reviewed: e.state === 'kept', disabled: false });
  expect(reasonFor([old(1, 'kept', O)], (e) => ({ ...now(e), disabled: true }))).toBe('可能与 DK-1（已停用）说的是同一件事：磨损不宜超过 0.2 mm');
  const all = [old(1, 'kept', { ...O, conditions: '干摩擦' }), old(2, 'free', O2), old(3, 'dropped', A), old(4, 'deleted', A2)];
  expect(reasonFor(all.slice(0, 2), now)).toBe('可能与 DK-1（已核对）、DK-2（已发布）说的是同一件事：磨损不宜超过 0.2 mm（适用条件：干摩擦）；磨损最多为 0.2 mm');
  expect(reasonFor(all.slice(2), now, '单位漏填了')).toBe('单位漏填了。相关的旧结论：不收录的一条，间隙变大使磨损加快；已删掉的一条，磨损随间隙增大而加剧');
  expect(reasonFor(all, now)).toContain('等 4 条说的是同一件事');
});

describe('随机组合', () => {
  /** 固定种子 */
  const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const STATEMENTS = ['磨损不宜超过', '磨损最多为', '间隙须小于', '载荷限值为'];
  const PLACES = [SENTENCE, ELSEWHERE, from('Wear limit would be 0.2 mm or 0.3 mm', 0), from('Third sentence, on the next batch.', 5)];
  const STATES: State[] = ['free', 'kept', 'open', 'dropped', 'deleted'];
  const make = (seed: number) => {
    const next = random(seed);
    const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
    const record = (): Content => { const value = pick([undefined, 0.2, 0.3, 5]); const unit = pick(['mm', 'N']); return { ...content(`${pick(STATEMENTS)}${value === undefined ? '规定' : ` ${value} ${unit}`}`, value, unit), kind: pick(['mechanism', 'mechanism', 'material']) }; };
    const earlier = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, i) => old(i + 1, pick(STATES), record(), { ...pick(PLACES), batch: pick([1, 5]) }));
    const rows = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, i) => ({ failed: next() < 0.3, row: fresh(100 + i, record(), { ...pick(PLACES), batch: pick([1, 5]), sameAs: next() < 0.5 ? pick(earlier).row.id : null }) }));
    const mixed = [...rows].map((x) => ({ x, at: next() })).sort((a, b) => a.at - b.at).map(({ x }) => x);
    return { earlier, rows, mixed };
  };
  const brief = (outcomes: ReturnType<typeof settle>) => [...outcomes].map(([id, o]) => [id, o.as, 'old' in o ? o.old.row.id : 'related' in o ? o.related.map((e) => e.row.id) : null]).sort((a, b) => Number(a[0]) - Number(b[0]));
  const cases = Array.from({ length: 1500 }, (_, seed) => make(seed));

  it('打乱先后，结果相同', () => {
    for (const { earlier, rows, mixed } of cases) expect(brief(settle(mixed, [...earlier].reverse()))).toEqual(brief(settle(rows, earlier)));
  });

  it('旧的不变，只有没有人动过的能换；每条新结论都有去处；与已发布的引自同一处、数值不同的不自动发布', () => {
    const seen = new Set<string>();
    for (const { earlier, rows } of cases) {
      const before = JSON.stringify(earlier);
      const outcomes = settle(rows, earlier);
      expect(JSON.stringify(earlier)).toBe(before);
      expect([...outcomes.keys()]).toEqual(rows.map((r) => r.row.id));
      const changed: number[] = [];
      for (const { row, failed } of rows) {
        const outcome = outcomes.get(row.id)!;
        seen.add(outcome.as);
        if (outcome.as === 'repeated') expect(earlier.some((e) => e.keys.has(keyOf(row)))).toBe(true);
        if (outcome.as === 'replaces') {
          expect([outcome.old.state, failed, outcome.old.record.value, outcome.old.record.unit]).toEqual(['free', false, row.record.value, row.record.unit]);
          changed.push(outcome.old.row.id);
        }
        if (outcome.as === 'new') expect(earlier.filter((e) => row.sameAs === e.row.id || samePlace(e.row, row))).toEqual([]);
      }
      expect(new Set(changed).size).toBe(changed.length);
    }
    expect([...seen].sort()).toEqual(['asks', 'new', 'repeated', 'replaces']);
  });
});
