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

const readExisting = (): PatentText | undefined => {
  try {
    return PatentText.parse(JSON.parse(readFileSync(target, 'utf8')));
  } catch {
    problems.push(`${target} 已存在，但内容读不出来；请先检查这个文件`);
    return undefined;
  }
};
if (problems.length === 0 && existsSync(target)) {
  const existing = readExisting();
  if (existing && values.write && (existing.doc_id !== text.doc_id || existing.publication !== publication)) {
    problems.push(`${target} 现在是 ${existing.doc_id} 的 ${existing.publication}，没有覆盖；确要更换请先移走该文件`);
  } else if (existing && !values.write) {
    problems.push(...differences(existing, text));
    if (!problems.length) console.log(`与 ${target} 一致`);
  }
} else if (problems.length === 0 && !values.write) problems.push(`${target} 不存在；要生成请加 --write`);
if (problems.length === 0 && values.write) {
  writeFileSync(target, JSON.stringify(PatentText.parse(text), null, 1));
  console.log(`已写入 ${target}`);
}
for (const p of problems) console.log(`错误  ${p}`);
if (problems.length) process.exitCode = 1;
