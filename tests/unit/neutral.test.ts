import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { REPO } from '../library.ts';

// 平台内核不得出现具体品类，注释也不行；品类内容只能放在 domains/
const PRODUCT = /fishing|\breels?\b|\bgears?\b|chainring|渔轮|纺车|水滴轮|齿轮|主齿|小齿|链轮|SRAM|Shimano/i;

it('packages/ 不含具体品类的词', () => {
  const files = globSync('packages/**/*.{ts,json,sql,vue,css,html}', { cwd: REPO, exclude: (f) => /node_modules|dist/.test(f) });
  expect(files.length).toBeGreaterThan(15);
  const hits = files.flatMap((f) => readFileSync(join(REPO, f), 'utf8').split('\n').flatMap((line, i) => (PRODUCT.test(line) ? [`${f}:${i + 1} ${line.trim()}`] : [])));
  expect(hits).toEqual([]);
});
