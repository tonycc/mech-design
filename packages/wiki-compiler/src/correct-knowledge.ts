// 按报告的错误更正一条设计知识：只改结论和适用条件。先存为待发布的改动，由平台负责人在“发布更新”页确认后才写入记录

import { closeReport, type Db, getOpenReport, type Handler, pendingKnowledge, saveCorrection, UserError } from '@mech-design/server';
import { type ChangeOf, type ChangePayload, type KnowledgeCorrection, HARDNESS_SCALES, type KnowledgeRecord, UNITS } from '@mech-design/shared';
import { loadGood, type Place, withRecords } from './commit-records.ts';
import { knowledgeHash } from './content-hash.ts';
import type { Library } from './library.ts';
import { mustApply } from './publish-changes.ts';
import { change as setRecord, type Changes } from './records.ts';

/** 单位的英文全称，单复数和 metre 一类的拼法由程序补上 */
const NAMES: Record<string, string> = {
  newton: 'N', kilonewton: 'kN', millimeter: 'mm', centimeter: 'cm', micrometer: 'um', micron: 'um', meter: 'm', gram: 'g', kilogram: 'kg',
  pascal: 'Pa', kilopascal: 'kPa', megapascal: 'MPa', gigapascal: 'GPa', hertz: 'Hz', kilohertz: 'kHz', watt: 'W', kilowatt: 'kW', decibel: 'dB', millisecond: 'ms',
};
export const UNIT_WORDS: Record<string, string> = Object.fromEntries(Object.entries(NAMES).flatMap(([name, unit]) => (
  [name, name.replace(/meter$/, 'metre')].flatMap((n) => [n, `${n}s`]).flatMap((n) => [n, n[0]!.toUpperCase() + n.slice(1)]).map((n) => [n, unit]))));
/** 单位的其他写法，按 NFKC 归一以后的样子。只换写法，不换算 */
export const UNIT_ALIASES: Record<string, string> = {
  ...UNIT_WORDS,
  Nm: 'N·m', 'N.m': 'N·m', Nmm: 'N·mm', 'N.mm': 'N·mm', RPM: 'rpm', 'r.p.m': 'rpm', 'rev/min': 'rpm', sec: 's', second: 's', seconds: 's', minute: 'min', minutes: 'min', hour: 'h', hours: 'h', hr: 'h', hrs: 'h', percent: '%',
  'm/s/s': 'm/s2', MPH: 'mph', 'mi/h': 'mph', kph: 'km/h', KN: 'kN', Kg: 'kg', KG: 'kg', Mpa: 'MPa', MPA: 'MPa', GPA: 'GPa', kHZ: 'kHz',
  牛顿: 'N', 牛: 'N', 千牛: 'kN', '牛顿·米': 'N·m', 牛顿米: 'N·m', '牛·米': 'N·m', 牛米: 'N·m', '牛·毫米': 'N·mm', '牛顿·毫米': 'N·mm', 牛毫米: 'N·mm', 牛顿毫米: 'N·mm', '牛顿/毫米': 'N/mm', 牛顿每毫米: 'N/mm', '牛/毫米': 'N/mm', 牛每毫米: 'N/mm',
  帕: 'Pa', 千帕: 'kPa', 兆帕: 'MPa', 吉帕: 'GPa', 厘米: 'cm', 平方毫米: 'mm2', '毫米^2': 'mm2', 毫米2: 'mm2', 立方毫米: 'mm3', '毫米^3': 'mm3', 毫米3: 'mm3', 公斤: 'kg', 赫兹: 'Hz', 千赫: 'kHz', 分贝: 'dB', 毫秒: 'ms', 千瓦: 'kW',
  转每分钟: 'rpm', 转每分: 'rpm', '转/分钟': 'rpm', '转/分': 'rpm', '米/秒': 'm/s', 米每秒: 'm/s', '毫米/秒': 'mm/s', 毫米每秒: 'mm/s', '米/秒2': 'm/s2', '米/秒^2': 'm/s2', '米/二次方秒': 'm/s2', 米每二次方秒: 'm/s2', 米每秒平方: 'm/s2',
  '公里/小时': 'km/h', 公里每小时: 'km/h', '千米/小时': 'km/h', 千米每小时: 'km/h', '英里/小时': 'mph', 英里每小时: 'mph',
  HRc: 'HRC', 'μm': 'um', 微米: 'um', 毫米: 'mm', 米: 'm', '°C': 'degC', 摄氏度: 'degC', '°': 'deg', 度: 'deg', 千克: 'kg', 克: 'g', 秒: 's', 分钟: 'min', 小时: 'h', 'N*m': 'N·m', 'N*mm': 'N·mm', 'r/min': 'rpm', 元: 'CNY',
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UNIT = [...UNITS.filter((u) => u !== '1'), ...Object.keys(UNIT_ALIASES)].sort((a, b) => b.length - a.length).map((u) => escape(u.normalize('NFKC'))).join('|');
/** “第 2 级”这类序号不算；后面还连着别的单位的不取前一半；不认识的单位照原文留着，不当作没有单位 */
const QUANTITY = new RegExp(`(?<![\\d.]|第\\s*)(?:(?<![\\w%])(-))?(\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d*\\.\\d+|\\d+)(?:\\s*(?:(${UNIT})(?![A-Za-z\\d/·*^]|[\\s.-]*(?:(?:milli|centi)?met(?:er|re)|per[\\s-]|seconds?|hours?|hrs?|(?:of )?force)|\\s*[×・·]\\s*(?:[毫厘]?米|m(?![A-Za-z]))|每(?:[毫厘千]?米|秒|分|小时|[平立]方)|[顿钟]|[毫厘]?米|秒|小时|(?<=瓦)时|[平立]方)|([A-Za-zμΩ°%‰][^\\s,，。；;、）)]*)))?`, 'gu');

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

/** 换掉一条设计知识，没有的加上 */
export function setKnowledge(library: Library, domainId: string, content: KnowledgeRecord): Changes {
  const changes: Changes = new Map();
  setRecord(changes, library, { kind: 'knowledge', id: content.record_id, domainId, content });
  return changes;
}

type Texts = Pick<ChangePayload['correction'], 'statement' | 'conditions'>;
/** 改后的整条。内容变了，以前的核对不再算数 */
export const corrected = (record: KnowledgeRecord, { statement, conditions }: Texts): KnowledgeRecord => {
  const { reviewed_on: _on, reviewed_hash: _hash, ...rest } = record;
  return { ...rest, ...(statement === undefined ? {} : { statement }), ...(conditions === undefined ? {} : { conditions }), reviewed_by: null };
};

export function applyCorrection(library: Library, { target, payload: { statement, conditions }, baseHash }: Omit<ChangeOf<'correction'>, 'id'>): Changes {
  const entry = library.knowledge.find((k) => k.record.record_id === target);
  if (!entry) throw new UserError(`${target} 已经移除`);
  if (knowledgeHash(library, entry.record) !== baseHash) throw new UserError('更正以后，记录里的内容又变了');
  return setKnowledge(library, entry.packageId, corrected(entry.record, { ...(statement === undefined ? {} : { statement }), ...(conditions === undefined ? {} : { conditions }) }));
}

/** 知识库里的一条设计知识，没有时返回 null */
export async function publishedEntry(place: Place, recordId: string) {
  const library = await loadGood(place);
  const found = library.knowledge.find((k) => k.record.record_id === recordId)?.record;
  return found ? { library, record: found, hash: knowledgeHash(library, found) } : null;
}

/** 更正并处理这条报错，存为待发布的改动；没有这条报错时返回 null。同一条已有待发布的更正时，以这次为准 */
export const correctKnowledge = ({ db, root }: { db: Db; root: string }, reportId: number, input: KnowledgeCorrection, handler: Handler): Promise<object | null> =>
  withRecords(db, async () => {
    const report = await getOpenReport(db, reportId);
    if (!report) return null;
    if (report.targetType !== 'knowledge') throw new UserError('这里只能更正设计知识，其他内容请直接修改记录');
    const { targetId } = report;
    const found = await publishedEntry({ db, root }, targetId);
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
      await saveCorrection(tx, change, correction?.id);
      // 别人刚刚处理了这条报错时抛错，更正也不存
      return closeReport(tx, reportId, 'corrected_pending', input.note, handler);
    });
  });
