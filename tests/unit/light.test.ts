import { describe, expect, it } from 'vitest';
import { CUSTOMER_REASONS, explainLight } from '@mech-design/shared';

const split = { parseState: 'elements_done' as const };
const active = { publicSourceStatus: 'GRANTED_ACTIVE' as const, officialRegisterVerified: false, statusLight: 'RED' as const };
const verified = (statusLight: 'RED' | 'YELLOW' | 'WHITE', publicSourceStatus: 'GRANTED_ACTIVE' | 'INACTIVE_REPORTED' = 'GRANTED_ACTIVE') => ({ publicSourceStatus, officialRegisterVerified: true, statusLight });

describe('客户查册叠加', () => {
  it('没有客户查册时与知识库结果相同', () => {
    expect(explainLight(split, active)).toEqual({ light: 'RED', reason: '已授权有效' });
    expect(explainLight(split, active, null)).toEqual({ light: 'RED', reason: '已授权有效' });
  });
  it.each([
    ['知识库未查册，客户查得失效', split, active, 'WHITE', { light: 'WHITE', reason: '客户查册失效' }],
    ['知识库未查册，客户查得有效，已授权且已拆解', split, active, 'RED', { light: 'RED', reason: '客户查册有效' }],
    ['知识库未查册，客户存疑', split, active, 'YELLOW', { light: 'YELLOW', reason: '客户查册存疑' }],
    ['客户查得有效，但未拆解', { parseState: 'not_split' as const }, active, 'RED', { light: 'YELLOW', reason: '已授权，未拆解' }],
    ['客户查得有效，但未取到原文', { parseState: 'not_fetched' as const }, active, 'RED', { light: 'YELLOW', reason: '未取到原文' }],
    ['客户查得有效，但解析失败', { parseState: 'failed' as const }, active, 'RED', { light: 'YELLOW', reason: '解析失败' }],
    ['客户查得有效，但还在审查', split, { ...active, publicSourceStatus: 'PENDING' as const, statusLight: 'YELLOW' as const }, 'RED', { light: 'YELLOW', reason: '审查中' }],
    ['客户查得有效，但状态不明', split, { ...active, publicSourceStatus: 'UNKNOWN' as const, statusLight: 'YELLOW' as const }, 'RED', { light: 'YELLOW', reason: '状态不明' }],
    ['两方都查得失效', split, verified('WHITE'), 'WHITE', { light: 'WHITE', reason: '已查册失效' }],
    ['两方都查得有效', split, verified('RED'), 'RED', { light: 'RED', reason: '已查册有效' }],
    ['知识库查得有效但未授权，客户存疑', split, verified('YELLOW', 'INACTIVE_REPORTED'), 'YELLOW', { light: 'YELLOW', reason: '已查册有效，未见授权文本' }],
    ['知识库查得有效但未授权，客户查得有效', split, verified('YELLOW', 'INACTIVE_REPORTED'), 'RED', { light: 'YELLOW', reason: '已查册有效，未见授权文本' }],
    ['知识库查得有效但未授权，客户失效', split, verified('YELLOW', 'INACTIVE_REPORTED'), 'WHITE', { light: 'YELLOW', reason: '查册结论不一致', conflict: true }],
    ['公开源说失效，两方都查得有效', split, verified('RED', 'INACTIVE_REPORTED'), 'RED', { light: 'RED', reason: '已查册有效' }],
    ['查得有效，但未拆解', { parseState: 'not_split' as const }, verified('RED', 'INACTIVE_REPORTED'), 'RED', { light: 'YELLOW', reason: '已授权，未拆解' }],
    ['知识库失效、客户有效', split, verified('WHITE'), 'RED', { light: 'YELLOW', reason: '查册结论不一致', conflict: true }],
    ['知识库有效、客户失效，不显示白灯', split, verified('RED'), 'WHITE', { light: 'YELLOW', reason: '查册结论不一致', conflict: true }],
    ['知识库有效、客户存疑', split, verified('RED'), 'YELLOW', { light: 'YELLOW', reason: '查册结论不一致', conflict: true }],
  ] as const)('%s', (_name, patent, right, customer, expected) => {
    expect(explainLight(patent, right, { statusLight: customer })).toEqual(expected);
  });
  it('客户查册带来的原因只用固定文案，不带客户的备注', () => {
    const note = '客户内部备注';
    for (const parseState of ['elements_done', 'not_split', 'not_fetched', 'failed'] as const)
      for (const right of [active, verified('RED'), verified('WHITE')])
        for (const statusLight of ['RED', 'YELLOW', 'WHITE'] as const) {
          const product = explainLight({ parseState }, right);
          const { reason } = explainLight({ parseState }, right, { statusLight, note } as never);
          expect([product.reason, ...CUSTOMER_REASONS]).toContain(reason);
          expect(reason).not.toMatch(/本公司|备注/);
        }
  });
});
