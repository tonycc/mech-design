// 按报告的错误更正一条设计知识：只改结论和适用条件。先存为待发布的改动，由平台负责人在“发布更新”页确认后才写入 records/

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { closeReport, type Db, getOpenReport, type Handler, pendingKnowledge, saveCorrection, schema, UserError } from '@mech-design/server';
import { type ChangeOf, type ChangePayload, type KnowledgeCorrection, HARDNESS_SCALES, type KnowledgeRecord, UNITS } from '@mech-design/shared';
import { eq } from 'drizzle-orm';
import { isMap, isScalar, isSeq, parse, parseDocument } from 'yaml';
import { withRecords } from './commit-records.ts';
import { type Changes, readGood } from './family-records.ts';
import { knowledgeHash } from './content-hash.ts';
import type { Library } from './library.ts';
import { mustApply } from './publish-changes.ts';
import { importLibrary } from './sync-index.ts';

/** 单位的其他写法，按 NFKC 归一以后的样子 */
export const UNIT_ALIASES: Record<string, string> = { HRc: 'HRC', 'μm': 'um', 微米: 'um', 毫米: 'mm', 米: 'm', '°C': 'degC', 摄氏度: 'degC', '°': 'deg', 度: 'deg', 千克: 'kg', 克: 'g', 秒: 's', 分钟: 'min', 小时: 'h', 'N*m': 'N·m', 'N*mm': 'N·mm', 'r/min': 'rpm', 元: 'CNY' };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UNIT = [...UNITS.filter((u) => u !== '1'), ...Object.keys(UNIT_ALIASES)].sort((a, b) => b.length - a.length).map((u) => escape(u.normalize('NFKC'))).join('|');
/** “第 2 级”这类序号不算；不认识的单位照原文留着，不当作没有单位 */
const QUANTITY = new RegExp(`(?<![\\d.]|第\\s*)(?:(?<![\\w%])(-))?(\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d*\\.\\d+|\\d+)(?:\\s*(?:(${UNIT})(?![A-Za-z\\d/·*^])|([A-Za-zμΩ°%‰][^\\s,，。；;、）)]*)))?`, 'gu');

const SCALE_BEFORE = new RegExp(`(?<![A-Za-z\\d])(${[...HARDNESS_SCALES].sort((a, b) => b.length - a.length).join('|')})[ \\t\\u202f]*(?:[≥≤><=≈]|>=|<=)?[ \\t\\u202f]*$`);
/** 各标度能取的值；超出的不是硬度，如标准号 HB 2219 */
const SCALE_LIMITS: Record<(typeof HARDNESS_SCALES)[number], [number, number]> = { HRC: [15, 75], HRA: [15, 100], HRB: [15, 130], HV: [0, 3000], HBW: [0, 700], HB: [0, 700] };
/** 数后面跟着这些字的，是个数或编号，不是缺单位的量 */
export const COUNTED = /^\s*[个個只件次倍级級层層齿齒歯圈颗顆根片条條道种種类類项項步處处章節节頁页图圖点點对對组組套代位号號]/u;
const COUNTED_WORD = /^\s*(?:times|samples?|specimens?|points?|tests?|readings?|places?|locations?|parts?|pieces?|pcs)(?![A-Za-z])/i;
/** 标度写在前面时，数后面的“度”和 min（最小）不是角度和时间：HRC58度、HRC58 min */
export const SCALE_WORD = /^\s*(?:度|min(?![A-Za-z]))/;
/** 硬度标度常写在数前面：HRC58、HRC 58、HRC≥58。before 和 after 是数前后的文字；length 是标度到数之间的长度 */
export function scaleBefore(before: string, value: number, after: string): { unit: string; length: number } | undefined {
  const [whole, unit] = SCALE_BEFORE.exec(before) ?? [];
  if (!whole || !unit) return undefined;
  const [least, most] = SCALE_LIMITS[unit as keyof typeof SCALE_LIMITS];
  if (value < least || value > most || COUNTED.test(after) || COUNTED_WORD.test(after)) return undefined;
  // 标准号带着年份：HB 231-76
  if (unit === 'HB' && value >= 100 && /^-(?:(?:19|20)\d{2}|\d{2})(?![\d.])/.test(after)) return undefined;
  return { unit, length: whole.length };
}
/** 范围和公差只写一次标度的，后一个数也是：HRC58~62、HRC 60±2 */
export const SCALE_RANGE = /^\s*(?:[-~〜±]|\+\/-|(?:to|bis)(?![A-Za-z])|[至到])\s*$/;

export interface Quantity { value: number; unit: string; text: string }
/** 文字里的数量；没有写单位的记为 1 */
export function quantities(text: string): Quantity[] {
  const source = text.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-');
  let done = 0;
  /** 前一个数的标度写在它前面时，是哪个标度 */
  let scale: string | undefined;
  return [...source.matchAll(QUANTITY)].map((m) => {
    const [whole, sign, digits, known, other] = m;
    const between = source.slice(done, m.index);
    const value = Number((sign ?? '') + digits!.replaceAll(',', ''));
    const after = source.slice(m.index + (sign ?? '').length + digits!.length);
    const bare = !known && !other;
    const before = bare || SCALE_WORD.test(after) ? scaleBefore(between, value, after) : undefined;
    scale = before?.unit ?? (bare && SCALE_RANGE.test(between) ? scale : undefined);
    done = m.index + whole.length;
    return {
      value,
      unit: scale ?? (known ? (UNIT_ALIASES[known] ?? known) : (other ?? '1')),
      text: `${before ? between.slice(-before.length) : ''}${whole}`.trim(),
    };
  });
}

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
type Edits = Partial<Record<'statement' | 'conditions' | 'severity' | 'reviewed_by', string | null>> & Partial<Record<(typeof REVIEW_LINES)[number], string | null>>;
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
  // 没有写值的，前后要留空格
  const replace = ([from, to]: readonly number[], value: string | null) => spots.push({ from: from!, to: to!, text: (source[from! - 1] === ':' ? ' ' : '') + JSON.stringify(value) + (source[to!] === '#' ? ' ' : '') + (source.slice(from, to).endsWith('\n') ? '\n' : '') });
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

type Texts = Pick<ChangePayload['correction'], 'statement' | 'conditions'>;
/** 改后的整条。内容变了，以前的核对不再算数 */
export const corrected = (record: KnowledgeRecord, { statement, conditions }: Texts): KnowledgeRecord => {
  const { reviewed_on: _on, reviewed_hash: _hash, ...rest } = record;
  return { ...rest, ...(statement === undefined ? {} : { statement }), ...(conditions === undefined ? {} : { conditions }), reviewed_by: null };
};

export function applyCorrection(root: string, library: Library, { target, payload: { statement, conditions }, baseHash }: Omit<ChangeOf<'correction'>, 'id'>): Changes {
  const entry = library.knowledge.find((k) => k.record.record_id === target);
  if (!entry) throw new UserError(`${target} 已经移除`);
  if (knowledgeHash(library, entry.record) !== baseHash) throw new UserError('更正以后，记录里的内容又变了');
  return new Map([[entry.where, editKnowledge(readFileSync(join(root, entry.where), 'utf8'), target, {
    ...(statement === undefined ? {} : { statement }), ...(conditions === undefined ? {} : { conditions }), reviewed_by: null, reviewed_on: null, reviewed_hash: null,
  })]]);
}

/** 记录里的一条设计知识，内容须与门户上的相同；没有时返回 null。文件改过而没有发布的，先发布，请人看过再来 */
export async function publishedEntry(db: Db, root: string, recordId: string, action: string) {
  const library = readGood(root);
  const record = library.knowledge.find((k) => k.record.record_id === recordId)?.record;
  const [published] = await db.select({ contentHash: schema.designKnowledge.contentHash }).from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, recordId));
  if (!record || !published) return null;
  const hash = knowledgeHash(library, record);
  if (hash === published.contentHash) return { library, record, hash };
  await importLibrary(db, library);
  throw new UserError(`记录文件里的这条知识已经改过，刚刚才发布。请刷新页面，核对后再${action}`);
}

/** 更正并处理这条报错，存为待发布的改动；没有这条报错时返回 null。同一条已有待发布的更正时，以这次为准；voided 表示以前的审定已作废 */
export const correctKnowledge = ({ db, root }: { db: Db; root: string }, reportId: number, input: KnowledgeCorrection, handler: Handler): Promise<{ voided: boolean } | null> =>
  withRecords({ db, root }, async () => {
    const report = await getOpenReport(db, reportId);
    if (!report) return null;
    if (report.targetType !== 'knowledge') throw new UserError('这里只能更正设计知识，其他内容请直接修改记录');
    const { targetId } = report;
    const found = await publishedEntry(db, root, targetId, '更正');
    if (!found) throw new UserError(`${targetId} 已经移除，不能更正`);
    const { library, record, hash } = found;
    const { correction } = await pendingKnowledge(db, targetId);
    if (correction && correction.baseHash !== hash) throw new UserError('上次更正以后，记录里的内容又变了，没有保存。请先在“发布更新”页撤回原来的更正，再重新更正');
    if ((correction?.payload.hash ?? hash) !== input.contentHash) throw new UserError('这条知识刚刚改过，没有保存。请刷新页面，核对后再更正');
    /** 与 from 不同的几栏 */
    const changed = (from: KnowledgeRecord): Texts => ({ ...(from.statement.trim() === input.statement ? {} : { statement: input.statement }), ...(from.conditions.trim() === input.conditions ? {} : { conditions: input.conditions }) });
    if (!Object.keys(changed(correction ? corrected(record, correction.payload) : record)).length) throw new UserError('结论和适用条件都没有改动，没有保存');
    const texts = changed(record);
    if (!Object.keys(texts).length) throw new UserError('与门户上现在的内容相同，没有保存。不用更正的，请在“发布更新”页撤回原来的更正');
    const conflict = texts.statement === undefined ? undefined : conflictingValue(record, texts.statement);
    if (conflict) throw new UserError(`这条知识另记有数值 ${record.value}${record.unit === '1' ? '' : ` ${record.unit}`}，结论里不能新写其他数（${conflict}）。请直接修改记录，再选“已转去修改记录”`);
    const change = { kind: 'correction' as const, target: targetId, title: record.statement, payload: { ...texts, hash: knowledgeHash(library, corrected(record, texts)), reports: [reportId] }, baseHash: hash, ...handler };
    mustApply(library, [change]);
    return db.transaction(async (tx) => {
      const voided = await saveCorrection(tx, change, correction?.id);
      // 别人刚刚处理了这条报错时抛错，更正也不存
      return (await closeReport(tx, reportId, 'corrected_pending', input.note, handler)) && { voided };
    });
  });
