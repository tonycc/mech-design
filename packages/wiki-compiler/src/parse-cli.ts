import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { PatentText } from '@mech-design/shared';
import { differences, readPatentPage } from './patent-page.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean', default: false } } });
const [page, publication, target] = positionals;
if (positionals.length !== 3 || !page || !publication || !target?.endsWith('.text.json')) {
  throw new Error('用法：pnpm patents:parse <原件.html> <公开号> <专利编号.text.json> [--write]');
}

const { text, problems } = readPatentPage(readFileSync(page, 'utf8'), basename(target, '.text.json'), publication);
const numbers = (kind: string) => text.claims.filter((c) => c.kind === kind).map((c) => c.claim_no).join('、') || '无';
console.log(`${publication}：${text.claims.filter((c) => c.kind !== 'deleted').length} 条权利要求`);
console.log(`独立 ${numbers('independent')}；引用其他主题 ${numbers('cross_reference')}；待人工确认 ${numbers('to_confirm')}；已删除 ${numbers('deleted')}`);

if (problems.length === 0 && values.write) {
  writeFileSync(target, JSON.stringify(text, null, 1));
  console.log(`已写入 ${target}`);
} else if (problems.length === 0) {
  if (!existsSync(target)) problems.push(`${target} 不存在；要生成请加 --write`);
  else problems.push(...differences(PatentText.parse(JSON.parse(readFileSync(target, 'utf8'))), text));
  if (!problems.length) console.log(`与 ${target} 一致`);
}
for (const p of problems) console.log(`错误  ${p}`);
if (problems.length) process.exitCode = 1;
