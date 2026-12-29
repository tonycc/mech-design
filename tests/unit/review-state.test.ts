import { cautionOf, originOf } from '@mech-design/shared';
import { expect, it } from 'vitest';
import { AROUND_CREDIBILITY } from '../../packages/wiki-compiler/src/draft-around.ts';
import { credibilityOf, PATENT_CREDIBILITY } from '../../packages/wiki-compiler/src/ingest/document-audit.ts';

it('程序提炼的各种写法都认得出，其余算人工录入', () => {
  for (const x of [AROUND_CREDIBILITY, PATENT_CREDIBILITY, credibilityOf('handbook', false), credibilityOf('paper', true)]) expect(originOf(x)).toBe('模型从原文提炼');
  for (const x of ['手工录入', '手册所述，未经实测验证']) expect(originOf(x)).toBe('人工录入');
});
it('只有设计基线和失效模式带提醒', () => {
  expect(['baseline', 'failure_mode'].map(cautionOf)).toEqual(Array(2).fill('采用前请结合实际工况确认'));
  expect(['mechanism', 'design_around', 'structure'].map(cautionOf)).toEqual([null, null, null]);
});
