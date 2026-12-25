// 按报告的错误更正一条设计知识：只改结论和适用条件，检查通过后写入 records/ 并立即发布。
// 改动先攒着、由平台负责人确认后再发布，由 P1-51 完成

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { closeReport, type Db, getOpenReport, type Handler, schema, UserError, withFetchLock } from '@mech-design/server';
import { type KnowledgeCorrection, type KnowledgeRecord, UNITS } from '@mech-design/shared';
import { eq } from 'drizzle-orm';
import { isMap, isScalar, isSeq, parse, parseDocument } from 'yaml';
import { commitRecords, mustPass } from './commit-records.ts';
import { type Changes, readGood } from './family-records.ts';
import { knowledgeHash } from './content-hash.ts';
import { importLibrary } from './sync-index.ts';

/** 单位的其他写法，按 NFKC 归一以后的样子 */
const UNIT_ALIASES: Record<string, string> = { 'μm': 'um', 微米: 'um', 毫米: 'mm', 米: 'm', '°C': 'degC', 摄氏度: 'degC', '°': 'deg', 度: 'deg', 千克: 'kg', 克: 'g', 秒: 's', 分钟: 'min', 小时: 'h', 'N*m': 'N·m', 'N*mm': 'N·mm', 'r/min': 'rpm', 元: 'CNY' };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UNIT = [...UNITS.filter((u) => u !== '1'), ...Object.keys(UNIT_ALIASES)].sort((a, b) => b.length - a.length).map((u) => escape(u.normalize('NFKC'))).join('|');
/** “第 2 级”这类序号不算；不认识的单位照原文留着，不当作没有单位 */
const QUANTITY = new RegExp(`(?<![\\d.]|第\\s*)(?:(?<![\\w%])(-))?(\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d*\\.\\d+|\\d+)(?:\\s*(?:(${UNIT})(?![A-Za-z\\d/·*^])|([A-Za-zμΩ°%‰][^\\s,，。；;、）)]*)))?`, 'gu');

export interface Quantity { value: number; unit: string; text: string }
/** 文字里的数量；没有写单位的记为 1 */
export const quantities = (text: string): Quantity[] =>
  [...text.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').matchAll(QUANTITY)].map(([whole, sign, digits, known, other]) => ({
    value: Number((sign ?? '') + digits!.replaceAll(',', '')),
    unit: known ? (UNIT_ALIASES[known] ?? known) : (other ?? '1'),
    text: whole.trim(),
  }));

/** 结论里有与这个单位相同的数，却没有一个等于这个数值时，返回这些数 */
export function mismatchedValues(statement: string, value: number, unit: string): string[] {
  const same = quantities(statement).filter((q) => q.unit === unit);
  return same.some((q) => q.value === value) ? [] : same.map((q) => q.text);
}

/** 带数值的知识，数值另记一栏，不在这里改。返回新结论里新出现、又与该数值和单位不都相同的数；原来写着的可以保留或删掉 */
export function conflictingValue({ statement, value, unit }: Pick<KnowledgeRecord, 'statement' | 'value' | 'unit'>, corrected: string): string | undefined {
  if (value === undefined || !unit) return undefined;
  const allowed = [{ value, unit: unit as string }, ...quantities(statement)];
  return quantities(corrected).find((q) => !allowed.some((a) => a.value === q.value && a.unit === q.unit))?.text;
}

/** 没有核对过的不写这两行：改成 null 表示去掉，原来没有的写在核对人后面 */
const REVIEW_LINES = ['reviewed_on', 'reviewed_hash'] as const;
type Edits = Partial<Record<'statement' | 'conditions' | 'reviewed_by', string | null>> & Partial<Record<(typeof REVIEW_LINES)[number], string | null>>;
/** 只替换这一条里改动的几个值，其余文字、排版和注释都不动 */
export function editKnowledge(source: string, recordId: string, changes: Edits, advice = '请直接修改记录，再选“已转去修改记录”'): string {
  const list = parseDocument(source).get('knowledge');
  const index = isSeq(list) ? list.items.findIndex((k) => isMap(k) && k.get('record_id') === recordId) : -1;
  const record = isSeq(list) ? list.items[index] : undefined;
  const rangeOf = (key: string) => {
    const node = isMap(record) ? record.get(key, true) : undefined;
    return isScalar(node) && node.range ? node.range : undefined;
  };
  const { reviewed_on: _on, reviewed_hash: _hash, ...values } = changes;
  const spots: { from: number; to: number; text: string }[] = [];
  const replace = ([from, to]: readonly number[], value: string | null) => spots.push({ from: from!, to: to!, text: JSON.stringify(value) + (source.slice(from, to).endsWith('\n') ? '\n' : '') });
  for (const [key, value] of Object.entries(values)) {
    const range = rangeOf(key);
    if (range) replace(range, value);
  }
  const by = rangeOf('reviewed_by');
  const flow = isMap(record) && record.flow;
  const lineEnd = (at: number) => (source.indexOf('\n', at) < 0 ? source.length : source.indexOf('\n', at));
  const added: string[] = [];
  for (const key of REVIEW_LINES) {
    const [value, old] = [changes[key], rangeOf(key)];
    if (value && old) replace(old, value);
    else if (value) added.push(`${key}: ${JSON.stringify(value)}`);
    // 连同前面的逗号或换行一起去掉
    else if (value === null && old) spots.push({ from: source.lastIndexOf(flow ? ',' : '\n', old[0]), to: flow ? old[1] : lineEnd(old[1]), text: '' });
  }
  if (added.length && by) {
    const at = flow ? by[1] : lineEnd(by[1]);
    const start = source.lastIndexOf('\n', by[0]) + 1;
    // 与核对人对齐；核对人写在“- ”后面的，列数相同
    const indent = ' '.repeat(source.slice(start, by[0]).search(/reviewed_by|"reviewed_by"|'reviewed_by'/));
    spots.push({ from: at, to: at, text: added.map((line) => `${flow ? ', ' : `\n${indent}`}${line}`).join('') });
  }
  const expected = parse(source);
  if (index >= 0) {
    Object.assign(expected.knowledge[index], changes);
    for (const key of REVIEW_LINES) if (changes[key] === null) delete expected.knowledge[index][key];
  }
  const edited = spots.sort((a, b) => b.from - a.from).reduce((out, { from, to, text }) => out.slice(0, from) + text + out.slice(to), source);
  // 用了锚点等特殊写法时，可能没改成，或连带改了别的记录
  let result: unknown;
  try {
    result = parse(edited);
  } catch {
    result = undefined;
  }
  if (index < 0 || !isDeepStrictEqual(result, expected)) throw new UserError(`${recordId} 在记录文件里的写法不能自动更正，${advice}`);
  return edited;
}

/** 更正并处理这条报错；没有这条报错时返回 null。检查不通过或发布失败时，文件、门户和报错都不变；还原不了，或不知道有没有发布的，如实说明 */
export async function correctKnowledge({ db, root }: { db: Db; root: string }, reportId: number, input: KnowledgeCorrection, handler: Handler): Promise<object | null> {
  return withFetchLock(db, async (alive) => {
    const report = await getOpenReport(db, reportId);
    if (!report) return null;
    if (report.targetType !== 'knowledge') throw new UserError('这里只能更正设计知识，其他内容请直接修改记录');
    const library = readGood(root);
    const entry = library.knowledge.find((k) => k.record.record_id === report.targetId);
    const [published] = await db.select({ contentHash: schema.designKnowledge.contentHash }).from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, report.targetId));
    if (!entry || !published) throw new UserError(`${report.targetId} 已经移除，不能更正`);
    const { where, record } = entry;
    const same = (key: 'statement' | 'conditions') => record[key].trim() === input[key];

    const changes: Changes = new Map();
    if (knowledgeHash(library, record) !== published.contentHash) {
      // 文件已改而没有发布：要么是上次写好文件后中断了，要么有人直接改了文件
      if (!(same('statement') && same('conditions') && record.reviewed_by === null && !record.reviewed_on)) {
        await importLibrary(db, library);
        throw new UserError('记录文件里的这条知识已经改过，刚刚才发布。请刷新页面，核对后再更正');
      }
    } else {
      if (published.contentHash !== input.contentHash) throw new UserError('这条知识刚刚改过，没有保存。请刷新页面，核对后再更正');
      if (same('statement') && same('conditions')) throw new UserError('结论和适用条件都没有改动，没有保存');
      const conflict = same('statement') ? undefined : conflictingValue(record, input.statement);
      if (conflict) throw new UserError(`这条知识另记有数值 ${record.value}${record.unit === '1' ? '' : ` ${record.unit}`}，结论里不能新写其他数（${conflict}）。请直接修改记录，再选“已转去修改记录”`);
      changes.set(where, editKnowledge(readFileSync(join(root, where), 'utf8'), report.targetId, {
        ...(same('statement') ? {} : { statement: input.statement }),
        ...(same('conditions') ? {} : { conditions: input.conditions }),
        // 内容变了，以前的核对不再算数
        reviewed_by: null,
        reviewed_on: null,
        reviewed_hash: null,
      }));
      mustPass(root, changes);
    }

    // 发布与处理结果一起生效；先占住这条报错，别人正在处理时不动文件
    return commitRecords({ db, root, alive }, changes, {
      settle: (tx) => closeReport(tx, reportId, 'corrected', input.note, handler),
      settled: async (tx) => (await tx.select({ status: schema.errorReports.status }).from(schema.errorReports).where(eq(schema.errorReports.id, reportId)))[0]?.status === 'corrected',
      words: { action: '更正', untouched: '记录和报错都没有改动', still: '，报错仍待处理', also: '和这条报错' },
    });
  });
}
