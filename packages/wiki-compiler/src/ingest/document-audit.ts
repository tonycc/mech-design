// 核对从文档拆出的单条结论：引文、页码、数值和单位都由程序对照原文，不信模型

import {
  ConclusionDraft, type DocumentKind, describeError, KnowledgeRecord, type StructureTerm, stripBlank, type SymptomTag, type ComponentSlot, UNITS, type UploadFormat,
} from '@mech-design/shared';
import { mismatchedValues, type Quantity, quantities } from '../correct-knowledge.ts';
import { locate, pageName, type Passage, whereOf } from './document-pages.ts';

/** 从文档能得出的类型。结构方案和规避参考不从文档生成 */
export const CONCLUSION_KINDS = ['mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'term'] as const;
type Kind = (typeof CONCLUSION_KINDS)[number];

const SOURCE_CREDIBILITY: Record<DocumentKind, string> = { paper: '论文所述，未经实测验证', standard: '标准条文', handbook: '手册所述，未经实测验证' };
/** 只写资料类型和文字怎么来的；有没有人工核对另有记录 */
export const credibilityOf = (kind: DocumentKind, scanned: boolean) => `${SOURCE_CREDIBILITY[kind]}；由大模型提炼${scanned ? '，文字由扫描件识别' : ''}`;
const NO_CONDITIONS = 'UNKNOWN（原文没有写明适用条件）';

/** 模型给出的一条，格式已整理，内容还没有核对 */
export interface Claimed {
  kind: string;
  statement: string;
  conditions: string;
  metric?: string | undefined;
  /** 写了却不是数字的为 NaN */
  value?: number | undefined;
  unit?: string | undefined;
  slots: string[];
  symptoms: string[];
  measure?: string | undefined;
  quotes: { page: number; text: string }[];
  language?: string | undefined;
}
export interface Checked {
  /** 能写进记录或待处理的字段，形状与 ConclusionDraft 的 record 相同 */
  record: ConclusionDraft['record'];
  quotes: { page: number; where: string; text: string }[];
  language: string | null;
  /** 可能是模型的错，重拆也许能好 */
  problems: string[];
  /** 原文本身缺少的，重拆也没有用 */
  final: string[];
}
export interface AuditContext {
  format: UploadFormat;
  kind: DocumentKind;
  refId: string;
  domain: string;
  /** 能引用的页 */
  pages: Map<number, Passage & { scanned: boolean }>;
  slots: ComponentSlot[];
  symptoms: SymptomTag[];
}

const object = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const string = (x: unknown): string => (typeof x === 'string' ? x.replaceAll('\0', '').trim() : typeof x === 'number' ? String(x) : '');
const array = (x: unknown): unknown[] => (Array.isArray(x) ? x : x === null || x === undefined || x === '' ? [] : [x]);

/** 整理模型给出的一条。格式不对的字段当作没有写，留给核对时说明，不让一条拖垮一整批 */
export function readClaimed(raw: unknown, language?: string): Claimed {
  const x = object(raw);
  const said = string(x.value);
  return {
    kind: string(x.kind), statement: string(x.statement), conditions: string(x.conditions), metric: string(x.metric) || undefined,
    value: said ? Number(said) : undefined, unit: string(x.unit) || undefined, slots: array(x.slots).map(string).filter(Boolean), symptoms: array(x.symptoms).map(string).filter(Boolean),
    measure: string(x.required_measure) || undefined,
    quotes: array(x.quotes).map(object).map((q) => ({ page: Number(string(q.page) || NaN), text: string(q.text) })).filter((q) => q.text),
    language,
  };
}

const listed = new Set<string>(UNITS.filter((u) => u !== '1'));
/** 原文里没有单位、本来就没有量纲的说法 */
const DIMENSIONLESS = /比(?!较|如|起)|系数|係数|因数|因子|倍|齿数|歯数|个数|件数|次数|圈数|级数|效率|\b(?:ratio|coefficient|factor|efficiency|number of|times|teeth)\b/iu;
/** 结论里跟着这些字的数是个数或编号，不是缺单位的量 */
const COUNTED = /^\s*[个個只件次倍级級层層齿齒歯圈颗顆根片条條道种種类類项項步处處年月日号號章节節页頁表图圖点點对對组組套代位%]/u;
/** 结论里连着这么多字与原文相同就算照抄。记录是公开的 */
const COPY_LENGTH = 30;

function copied(field: string, quote: string): boolean {
  const [own, original] = [stripBlank(field), stripBlank(quote)];
  for (let i = 0; i + COPY_LENGTH <= own.length; i++) if (original.includes(own.slice(i, i + COPY_LENGTH))) return true;
  return false;
}

interface Spot extends Quantity { at: number; end: number }
/** 连接两个数的写法：范围、公差和并列；后一个数写了单位，前一个是同样的单位 */
const JOINED = /^\s*(?:[-~〜±、]|\+\/-|(?:,\s*)?(?:to|and|or|through)\b|[至到和与或及])\s*$/iu;
/** 并列时前面几个之间的逗号；单独的逗号隔开的可能是两件事 */
const LISTED = /^\s*,\s*$/;
/** 文字里的数量，连同位置。“0.1 至 0.3 mm”“5 ± 0.1 mm”“5、10 和 20 N” 只在最后写一次单位的，前面的数也算有单位 */
export function measures(source: string): Spot[] {
  const text = plainText(source);
  let from = 0;
  const spots = quantities(text).map((q): Spot => {
    let at = text.indexOf(q.text, from);
    // 只是别的数里的一段，或“第 2 级”这样的序号
    while (at > 0 && /(?:[\d.]|第\s*)$/.test(text.slice(0, at)) && text.indexOf(q.text, at + 1) >= 0) at = text.indexOf(q.text, at + 1);
    from = at + q.text.length;
    return { ...q, at, end: from };
  });
  const digitsEnd = (s: Spot) => s.at + /^-?[\d.,]*\d/.exec(s.text)![0].length;
  let joined = false;
  for (let i = spots.length - 2; i >= 0; i--) {
    const [own, next] = [spots[i]!, spots[i + 1]!];
    const gap = text.slice(digitsEnd(own), next.at);
    const linked: boolean = JOINED.test(gap) || (joined && LISTED.test(gap));
    joined = linked && listed.has(next.unit);
    if (joined) Object.assign(own, { unit: next.unit, end: digitsEnd(own), text: text.slice(own.at, digitsEnd(own)) });
  }
  return spots;
}
const plainText = (s: string) => s.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-');

/** 引文在这个数旁边写明了它是比值、系数或个数；只看同一个分句 */
function dimensionless(value: number, quote: string): boolean {
  const text = plainText(quote);
  return measures(text).some((q) => {
    if (q.value !== value || listed.has(q.unit)) return false;
    const before = text.slice(Math.max(0, q.at - 60), q.at).split(/[;。；,，]|\.\s/).at(-1)!;
    const after = text.slice(q.at + /^-?[\d.,]*\d/.exec(q.text)![0].length).slice(0, 20).split(/[;。；,，]|\.\s/)[0]!;
    return DIMENSIONLESS.test(before) || DIMENSIONLESS.test(after);
  });
}

/** 结论里不带单位、又看不出是个数或编号的数 */
function bareNumbers(statement: string): Spot[] {
  const text = plainText(statement);
  return measures(text).filter((q) => {
    if (q.unit !== '1' || COUNTED.test(text.slice(q.end))) return false;
    // “ISO 286-2”“M8”“H7/g6” 这类代号里的数
    return !/[A-Za-z][A-Za-z/ .\-]*[\d.\-/:]*$/.test(text.slice(0, q.at)) && !/^[-/:]\d/.test(text.slice(q.end));
  });
}

const show = (value: number, unit: string) => `${value}${unit === '1' ? '' : ` ${unit}`}`;

/** 核对一条。只有 problems 和 final 都为空的才能发布 */
export function auditConclusion(claimed: Claimed, ctx: AuditContext): Checked {
  const problems: string[] = [];
  const final: string[] = [];
  const { statement, metric, value, measure } = claimed;

  // 引文和页码
  const quotes: Checked['quotes'] = [];
  const doubtful: string[] = [];
  for (const { page: no, text } of claimed.quotes) {
    const page = ctx.pages.get(no);
    const spot = page && locate(page.text, text);
    if (spot) {
      quotes.push({ page: no, where: whereOf(ctx.format, page, spot), text: spot.text });
      continue;
    }
    doubtful.push(text);
    const label = Number.isFinite(no) ? `所标的${pageName(ctx.format, no)}` : '';
    const others = [...ctx.pages.values()].filter((p) => locate(p.text, text)).map((p) => p.no);
    if (!label) problems.push('引文没有写明页码');
    else if (others.length) problems.push(`引文不在${label}，而在${pageName(ctx.format, others.join('、'))}`);
    else problems.push(`引文在${label}找不到，须逐字摘抄`);
  }
  if (!claimed.quotes.length) problems.push('没有来源：没有给出引文和页码');
  if (quotes.some((q) => stripBlank(q.text).length < 6)) problems.push('引文太短，看不出依据');

  // 结论本身
  if (!statement) problems.push('没有写明结论');
  else if (!/\p{Script=Han}/u.test(statement)) problems.push('结论不是中文');
  if (statement.length > 2000 || claimed.conditions.length > 1000 || (measure?.length ?? 0) > 1000) problems.push('结论、适用条件或对应措施太长');
  const known = (CONCLUSION_KINDS as readonly string[]).includes(claimed.kind);
  if (!known) problems.push(`没有“${claimed.kind}”这个类型`);
  if (quotes.some((q) => [statement, claimed.conditions, measure ?? '', metric ?? ''].some((f) => copied(f, q.text)))) problems.push('照抄了原文，须用自己的话概括');

  // 数值和单位。引文分开核对，免得把两处的数和单位拼到一起
  const have = quotes.flatMap((q) => measures(q.text));
  const same = (q: Quantity) => q.value === value;
  let unit = claimed.unit;
  // 只换写法（如 μm 写成 um），不换算
  const alias = unit && value !== undefined ? quantities(`${value} ${unit}`)[0]?.unit : undefined;
  if (alias && listed.has(alias)) unit = alias;
  const usable = !doubtful.length && quotes.length > 0;
  if (value === undefined) {
    if (metric || unit) problems.push('写了指标或单位，却没有数值');
  } else if (!Number.isFinite(value)) {
    problems.push('数值不是一个数；是范围的写进结论，数值、单位和指标都不填');
  } else {
    if (!metric) problems.push('有数值，没有写明指标');
    const found = have.filter(same);
    const written = found.find((q) => listed.has(q.unit));
    if (usable && !found.length) problems.push(`数值 ${show(value, unit ?? '1')} 不在引文里`);
    if (!unit) {
      if (written) problems.push(`引文里写的是 ${written.text}，单位漏填了`);
      else if (usable) final.push(`有数值没有单位：原文没有写明 ${value} 的单位`);
      else problems.push('有数值没有单位');
    } else if (unit === '1') {
      if (written) problems.push(`引文里写的是 ${written.text}，不是没有单位`);
      else if (found.length && !quotes.some((q) => dimensionless(value, q.text))) final.push(`有数值没有单位：原文没有写明 ${value} 的单位，也看不出是比值或系数`);
    } else if (!listed.has(unit)) {
      final.push(`单位 ${unit} 不在允许的单位表内`);
    } else {
      if (found.length && !found.some((q) => q.unit === unit)) problems.push(`引文里没有 ${show(value, unit)}，写的是 ${found.map((q) => q.text).join('、')}`);
      const wrong = mismatchedValues(statement, value, unit);
      if (wrong.length && !measures(statement).some((q) => q.value === value && q.unit === unit)) problems.push(`结论里写的是 ${wrong.join('、')}，与数值 ${show(value, unit)} 不一致`);
    }
  }
  if (usable) {
    const wrong: string[] = [];
    const handled = new Set([value]);
    for (const q of measures(statement)) {
      const matches = have.filter((h) => h.value === q.value);
      if (!matches.length || (q.unit !== '1' && !matches.some((h) => h.unit === q.unit))) wrong.push(q.unit === '1' || q.text.endsWith(q.unit) ? q.text : show(q.value, q.unit));
      else if (q.unit === '1' && matches.every((h) => listed.has(h.unit))) problems.push(`结论里的 ${q.text} 漏了单位`);
      else continue;
      handled.add(q.value);
    }
    if (wrong.length) problems.push(`结论里的 ${wrong.join('、')} 不在引文里`);
    const onPages = quotes.flatMap((q) => measures(ctx.pages.get(q.page)!.text));
    const loose = measures(`${claimed.conditions}\n${measure ?? ''}`).filter((q) => !onPages.some((h) => h.value === q.value && (h.unit === q.unit || q.unit === '1')));
    if (loose.length) problems.push(`适用条件或对应措施里的 ${loose.map((q) => q.text).join('、')} 不在这一页`);
    const bare = bareNumbers(statement).filter((b) => !handled.has(b.value) && !quotes.some((q) => dimensionless(b.value, q.text)));
    if (bare.length) final.push(`有数值没有单位：结论里的 ${bare.map((b) => b.text).join('、')}`);
  }

  // 适用范围
  const slots = [...new Set(claimed.slots)];
  const wrongSlots = slots.filter((s) => !ctx.slots.some((x) => x.id === s));
  if (wrongSlots.length) problems.push(`没有部位 ${wrongSlots.join('、')}`);
  const goodSlots = slots.filter((s) => !wrongSlots.includes(s));
  const failing = claimed.kind === 'failure_mode';
  const symptoms = failing ? [...new Set(claimed.symptoms)] : [];
  const wrongSymptoms = symptoms.filter((s) => !ctx.symptoms.some((x) => x.id === s));
  if (wrongSymptoms.length) problems.push(`没有登记故障现象 ${wrongSymptoms.join('、')}`);
  // 待处理的表单选不了部位，没有部位的失效模式存不进去，只能先按机理存下
  const unplaced = failing && !goodSlots.length;
  if (unplaced) (ctx.slots.length ? problems : final).push('这是失效模式，却没有写明部位；处理时只能按机理收录');
  if (failing && !measure) problems.push('失效模式没有写明对应措施');

  const kind: Kind = known && !unplaced ? (claimed.kind as Kind) : 'mechanism';
  return {
    record: {
      kind, statement, conditions: claimed.conditions || NO_CONDITIONS,
      ...(goodSlots.length ? { applies_to: { component_slots: goodSlots, architectures: [] } } : {}),
      ...(metric ? { metric } : {}), ...(value !== undefined && Number.isFinite(value) ? { value } : {}), ...(unit ? { unit } : {}),
      ...(kind === 'failure_mode' && measure ? { required_measure: measure } : {}),
      symptom_tags: kind === 'failure_mode' ? symptoms.filter((s) => !wrongSymptoms.includes(s)) : [], related_records: [],
      ...(quotes.length ? { sources: [...new Set(quotes.map((q) => `${ctx.refId}#${q.where}`))] } : {}),
      credibility: credibilityOf(ctx.kind, quotes.some((q) => ctx.pages.get(q.page)!.scanned)),
    },
    quotes: [...quotes, ...doubtful.map((text) => ({ page: 0, where: '没有核对上出处', text }))],
    language: claimed.language ?? null,
    problems, final,
  };
}

/** 存进采集库的一条还原成待核对的样子，写入前再核对一遍 */
export const reclaim = ({ record, quotes, language }: Pick<Checked, 'record' | 'quotes' | 'language'>): Claimed => ({
  kind: record.kind, statement: record.statement, conditions: record.conditions ?? '', metric: record.metric, value: record.value, unit: record.unit,
  slots: record.applies_to?.component_slots ?? [], symptoms: record.symptom_tags ?? [], measure: record.required_measure, quotes, language: language ?? undefined,
});

/** 写进记录的样子；严重度由研发负责人审定时填 */
export function toRecord(recordId: string, record: Checked['record']): KnowledgeRecord | { problem: string } {
  const parsed = KnowledgeRecord.safeParse({ ...record, record_id: recordId, reviewed_by: null, ...(record.kind === 'failure_mode' ? { severity: null } : {}) });
  return parsed.success ? parsed.data : { problem: describeError(parsed.error).join('；') };
}

/** 放进待处理的草稿。字段凑不齐的只留结论和引文，不让一条草稿拖垮整个任务 */
export function toDraft(domain: string, { record, quotes, language }: Pick<Checked, 'record' | 'quotes' | 'language'>): ConclusionDraft {
  const quote = quotes.length ? { quote: { text: quotes.map((q) => q.text).join('\n……\n'), where: [...new Set(quotes.map((q) => q.where))].join('、'), ...(language ? { language } : {}) } } : {};
  const full = ConclusionDraft.safeParse({ domain, ...quote, record });
  if (full.success) return full.data;
  const { statement, conditions, credibility, sources } = record;
  return ConclusionDraft.parse({ domain, ...quote, record: { kind: 'mechanism', statement, credibility, ...(conditions ? { conditions } : {}), ...(sources ? { sources } : {}) } });
}

export type FoundTerm = Pick<StructureTerm, 'id' | 'kind' | 'name'>;
