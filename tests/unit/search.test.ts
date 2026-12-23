import { describe, expect, it } from 'vitest';
import { explainLight, normalizeSearch, searchText, searchWords } from '@mech-design/shared';

describe('检索文本', () => {
  it('全角、大小写和换行写法统一；韩文空格保留', () => {
    expect(normalizeSearch('第１軸\n受 Pin\n Joint')).toBe('第1軸受pin joint');
    expect(['第1\n軸受', '第 1 轴承', 'リー\nル'].map(normalizeSearch)).toEqual(['第1軸受', '第1轴承', 'リール']);
    expect(normalizeSearch('두 개의')).toBe('두 개의');
  });
  it('字段之间不会拼成一个词', () => {
    expect(searchText(['销', null, '轴'])).toBe('销\n轴');
  });
  it('按空白拆词；专利号去掉空格和标点；没有文字的部分不算词', () => {
    expect(searchWords('销轴 Pin　pin - (')).toEqual(['销轴', 'pin']);
    expect(searchWords('US 9,000,001 B2')).toEqual(['us9000001b2']);
    expect(searchWords('直径 100000')).toEqual(['直径', '100000']);
    expect(searchWords(' - ')).toEqual([]);
  });
});

describe('灯号和原因', () => {
  const patent = { parseState: 'elements_done', grantState: 'granted' } as const;
  const right = { publicSourceStatus: 'GRANTED_ACTIVE', officialRegisterVerified: false, statusLight: 'RED' } as const;
  it.each([
    [{}, {}, 'RED', '已授权有效'],
    [{}, { officialRegisterVerified: true }, 'RED', '已查册有效'],
    [{}, { publicSourceStatus: 'PENDING', statusLight: 'YELLOW' }, 'YELLOW', '审查中'],
    [{}, { publicSourceStatus: 'UNKNOWN', statusLight: 'YELLOW' }, 'YELLOW', '状态不明'],
    [{}, { publicSourceStatus: 'INACTIVE_REPORTED', statusLight: 'YELLOW' }, 'YELLOW', '疑似失效，未查册'],
    [{ parseState: 'not_split' }, {}, 'YELLOW', '已授权，未拆解'],
    [{ parseState: 'failed' }, {}, 'YELLOW', '解析失败'],
    [{ parseState: 'not_split' }, { statusLight: 'WHITE', officialRegisterVerified: true }, 'WHITE', '已查册失效'],
  ] as const)('%o %o', (p, r, light, reason) => {
    expect(explainLight({ ...patent, ...p }, { ...right, ...r })).toEqual({ light, reason });
  });
});
