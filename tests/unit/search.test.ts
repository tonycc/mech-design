import { describe, expect, it } from 'vitest';
import { explainLight, normalizeSearch, searchText, searchWords } from '@mech-design/shared';

describe('检索文本', () => {
  it('全角、大小写和换行写法统一；韩文空格保留', () => {
    expect(normalizeSearch('第１軸\n受 Pin\n Joint')).toBe('第1軸受pin joint');
    expect(['第1\n軸受', '第 1 轴承', 'リー\nル'].map(normalizeSearch)).toEqual(['第1軸受', '第1轴承', 'リール']);
    expect(normalizeSearch('두 개의')).toBe('두 개의');
  });
  it('字段之间不会拼成一个词', () => {
    expect(searchText(['销', null, '轴'])).toBe('销\n|\n轴');
  });
  it('看不见的字符去掉，各种横线统一', () => {
    expect(normalizeSearch('pi\u00adn\u200b 2017\u2212205065')).toBe('pin 2017-205065');
  });
  const words = (input: string) => searchWords(input).map((w) => w.word);
  it.each([
    ['销轴 Pin　pin - (', ['销轴', 'pin']],
    ['销轴，页板、pin;leaf', ['销轴', '页板', 'pin', 'leaf']],
    [' - ', []],
    ['US 9,000,001 B2', ['us9000001b2']],
    ['US 9,000,001 hinge', ['us9000001', 'hinge']],
    ['专利号US9,000,001', ['us9000001']],
    ['US 90/000,001', ['us90000001']],
    ['US9000001B2,CN209000005S', ['us9000001b2', 'cn209000005s']],
    ['EP 9 000 003 A1', ['ep9000003a1']],
    ['KR 10-2090-0000002 핀', ['kr1020900000002', '핀']],
    ['ZL209000000005.X', ['cn209000000005x']],
    ['ZL 2090 0 0000005.1', ['cn2090000000051']],
    ['特開2090−000006号公報', ['jp2090000006']],
    ['特願2090-6', ['jp2090000006']],
    ['特開平5-12345', ['jph0512345']],
    ['特許第9000006号', ['jp9000006']],
    ['9000001 209000005', ['9000001', '209000005']],
    ['M3 100000', ['100000', 'm3']],
    ['直径 100000', ['100000', '直径']],
    ['at 1,000 cycles', ['at', '1,000', 'cycles']],
  ])('%s 拆成 %j', (input, expected) => {
    expect(words(input)).toEqual(expected);
  });
  it('专利号同时按原来的写法查，说明书里引用的也能找到', () => {
    expect(searchWords('特開2090-000006')).toEqual([{ word: 'jp2090000006', same: ['特開2090-000006'] }]);
  });
});

describe('灯号和原因', () => {
  const patent = { parseState: 'elements_done' } as const;
  const right = { publicSourceStatus: 'GRANTED_ACTIVE', officialRegisterVerified: false, statusLight: 'RED' } as const;
  it.each([
    [{}, {}, 'RED', '已授权有效'],
    [{}, { officialRegisterVerified: true }, 'RED', '已查册有效'],
    [{}, { publicSourceStatus: 'PENDING', statusLight: 'YELLOW' }, 'YELLOW', '审查中'],
    [{}, { publicSourceStatus: 'UNKNOWN', statusLight: 'YELLOW' }, 'YELLOW', '状态不明'],
    [{}, { publicSourceStatus: 'INACTIVE_REPORTED', statusLight: 'YELLOW' }, 'YELLOW', '疑似失效，未查册'],
    [{ parseState: 'not_split' }, {}, 'YELLOW', '已授权，未拆解'],
    [{ parseState: 'not_split' }, { publicSourceStatus: 'UNKNOWN', statusLight: 'YELLOW' }, 'YELLOW', '状态不明，未拆解'],
    [{ parseState: 'not_split' }, { publicSourceStatus: 'INACTIVE_REPORTED', statusLight: 'YELLOW' }, 'YELLOW', '疑似失效，未查册，未拆解'],
    [{ parseState: 'failed' }, {}, 'YELLOW', '解析失败'],
    [{ parseState: 'not_split' }, { statusLight: 'WHITE', officialRegisterVerified: true }, 'WHITE', '已查册失效'],
  ] as const)('%o %o', (p, r, light, reason) => {
    expect(explainLight({ ...patent, ...p }, { ...right, ...r })).toEqual({ light, reason });
  });
});
