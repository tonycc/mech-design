// 用本机保存的真实专利页检查权利要求解析有没有变。页面不进仓库，所以不在 CI 里运行

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMON, differences, type ParsedClaim, readLibrary, readPatentPage, readText, samplesIn } from '@mech-design/wiki-compiler';

const DIR = 'private/regression';
const EXPECTED = join(DIR, 'expected.json');
if (!existsSync(EXPECTED)) throw new Error(`缺少 ${EXPECTED}，无法回归；它和专利页只保存在平台负责人的电脑上`);

/** 同一件有原文页（.zh.html）时优先用它，另一页是译文 */
const pages = new Map<string, string>();
for (const dir of readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(DIR, e.name))) {
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.html')).sort()) {
    const publication = name.replace(/(\.zh)?\.html$/, '');
    if (name.endsWith('.zh.html') || !pages.has(publication)) pages.set(publication, join(dir, name));
  }
}

/** 专利页本身的缺陷，逐件登记；多出、消失或变化都算不一致 */
const known = JSON.parse(readFileSync(join(DIR, 'known-problems.json'), 'utf8')) as Record<string, string[]>;

let failed = 0;
const report = (publication: string, problems: string[]) => {
  if (problems.length) failed++;
  for (const p of problems) console.log(`错误  ${publication}  ${p}`);
};
const parse = (docId: string, publication: string) => {
  const page = pages.get(publication);
  return page ? readPatentPage(readFileSync(page, 'utf8'), docId, publication) : undefined;
};

const expected = JSON.parse(readFileSync(EXPECTED, 'utf8')) as Record<string, Omit<ParsedClaim, 'text'>[]>;
const others = JSON.parse(readFileSync(join(DIR, 'expected-others.json'), 'utf8')) as typeof expected;
const kinds: Record<string, number> = {};
for (const [publication, claims] of Object.entries({ ...others, ...expected })) {
  const result = parse(publication, publication);
  if (!result) {
    report(publication, ['缺少专利页']);
    continue;
  }
  const got = result.text.claims.map(({ text: _, ...c }) => c);
  const key = (c: Omit<ParsedClaim, 'text'> | undefined) => c && `${c.claim_no} ${c.kind} [${c.refers_to}] ${c.hash}`;
  const changed = Array.from({ length: Math.max(claims.length, got.length) }, (_, i) => [key(claims[i]), key(got[i])]).filter(([a, b]) => a !== b);
  const listed = known[publication] ?? [];
  report(publication, [
    ...result.problems.filter((p) => !listed.includes(p)),
    ...listed.filter((p) => !result.problems.includes(p)).map((p) => `登记的缺陷已不存在：${p}`),
    ...changed.map(([a, b]) => `原为 ${a ?? '无'}，现为 ${b ?? '无'}`),
  ]);
  if (publication in expected) for (const c of got) kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
}
console.log(`固定样本 ${Object.keys(expected).length} 件：${JSON.stringify(kinds)}`);

const library = readLibrary(samplesIn(process.cwd()));
for (const i of library.issues) if (i.level === 'error') report(i.where, [i.message]);
const records = library.families.flatMap((f) => f.patents.map((p) => ({ ...p, packageId: f.packageId })));
const covered = new Set([...Object.keys(expected), ...Object.keys(others), ...records.map((r) => r.text.publication)]);
for (const publication of pages.keys()) if (!covered.has(publication)) report(publication, ['没有期望值，这一页没有核对']);
console.log(`其他真实专利 ${Object.keys(others).length} 件`);
let compared = 0;
for (const { record, text, packageId } of records) {
  if (record.parse_state === 'not_fetched') continue;
  compared++;
  const { doc_id: docId, effective_publication: publication, raw_file: raw } = record;
  // 自动抓取的件，页面存在 raw/；样板的原件是 PDF，页面在 private/
  const kept = raw?.endsWith('.html') ? (raw.startsWith(`${COMMON}/`) ? raw : join(packageId === COMMON ? COMMON : `domains/${packageId}`, raw)) : undefined;
  const page = kept && existsSync(kept) ? kept : pages.get(publication);
  if (!page) {
    report(publication, ['缺少专利页']);
    continue;
  }
  const result = readText(readFileSync(page, 'utf8'), docId, publication);
  // 解析失败的没有全文可比
  if (record.parse_state === 'failed') continue;
  report(publication, result.text ? [...(text.description_incomplete ? [] : result.problems), ...differences(text, result.text)] : result.problems);
}
for (const [publication, problems] of Object.entries(known)) console.log(`已知缺陷  ${publication}  ${problems.join('；')}`);
console.log(`已入库专利 ${records.length} 件，核对 ${compared} 件；不一致 ${failed} 件`);
if (failed || !records.length || !Object.keys(expected).length) process.exitCode = 1;
