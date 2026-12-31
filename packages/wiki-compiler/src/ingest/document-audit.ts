// 核对从文档拆出的单条结论：引文、页码、数值和单位都由程序对照原文，不信模型

import {
  ConclusionDraft, type DocumentKind, describeError, EXTRACTED_BY_MODEL, KnowledgeRecord, metricName, type StructureTerm, stripBlank, type SymptomTag, type ComponentSlot, type UploadFormat,
} from '@mech-design/shared';
import { locate, pageName, type Passage, whereOf } from './document-pages.ts';
import { type DecimalStyle, decimalStyle, equationNumbers, glosses, strangeGrades, isDimensionless, isListed, knownEquations, lostSubscript, type Measure, measures, usesComma } from './measures.ts';

/** 从文档能得出的类型。结构方案和规避参考不从文档生成 */
export const CONCLUSION_KINDS = ['mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'term'] as const;
type Kind = (typeof CONCLUSION_KINDS)[number];
/** 从专利说明书能得出的类型。设计基线不从专利得出：专利只说明能这样做，不说明推荐这样做 */
export const PATENT_KINDS = ['mechanism', 'material', 'tolerance', 'failure_mode'] as const;

const SOURCE_CREDIBILITY: Record<DocumentKind, string> = { paper: '论文所述，未经实测验证', standard: '标准条文', handbook: '手册所述，未经实测验证' };
/** 只写资料类型和文字怎么来的；有没有人工核对另有记录 */
export const credibilityOf = (kind: DocumentKind, scanned: boolean) => `${SOURCE_CREDIBILITY[kind]}；${EXTRACTED_BY_MODEL}${scanned ? '，文字由扫描件识别' : ''}`;
export const PATENT_CREDIBILITY = `专利披露，无实测数据；${EXTRACTED_BY_MODEL}`;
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
  /** measure 表示是对应措施的依据 */
  quotes: { page: number; text: string; measure?: true }[];
  language?: string | undefined;
}
export interface Checked {
  /** 能写进记录或待处理的字段，形状与 ConclusionDraft 的 record 相同 */
  record: ConclusionDraft['record'];
  quotes: { page: number; where: string; text: string; measure?: true }[];
  language: string | null;
  /** 可能是模型的错，重拆也许能好 */
  problems: string[];
  /** 原文本身缺少的，重拆也没有用 */
  final: string[];
}
export interface AuditContext {
  /** 从专利说明书提炼：整篇说明书作为一页，原文本来就是公开的 */
  patent?: { language: string };
  format: UploadFormat;
  kind: DocumentKind;
  refId: string;
  domain: string;
  /** 能引用的页：整份资料里有可用文字的 */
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
  const quoted = (from: unknown) => array(from).map(object).map((q) => ({ page: Number(string(q.page) || NaN), text: string(q.text) })).filter((q) => q.text);
  const said = string(x.value);
  return {
    kind: string(x.kind), statement: string(x.statement), conditions: string(x.conditions), metric: string(x.metric) || undefined,
    value: said ? Number(said) : undefined, unit: string(x.unit) || undefined, slots: array(x.slots).map(string).filter(Boolean), symptoms: array(x.symptoms).map(string).filter(Boolean),
    measure: string(x.required_measure) || undefined,
    quotes: [...quoted(x.quotes), ...quoted(x.measure_quote).map((q) => ({ ...q, measure: true as const }))],
    language,
  };
}

/** 结论里连着这么多字与原文相同就算照抄，不计空白和标点。记录是公开的 */
const COPY_LENGTH = 30;
/** 适用条件里的数离引文多远以内才算 */
const NEARBY = 3000;
const kindsOf = (ctx: AuditContext) => (ctx.patent ? PATENT_KINDS : CONCLUSION_KINDS);
const words = (s: string) => s.normalize('NFKC').replace(/[\s\p{P}]/gu, '');
function copied(own: string, original: string): boolean {
  for (let i = 0; i + COPY_LENGTH <= own.length; i++) if (original.includes(own.slice(i, i + COPY_LENGTH))) return true;
  return false;
}

/** 同一份资料要核对很多条，每页只读一次 */
const commaPages = new WeakMap<AuditContext['pages'], Set<number>>();
const spotsOf = new WeakMap<Passage, Map<DecimalStyle, Measure[]>>();
/** 一页里的数量和小数的写法。小数点还是逗号，看语种和这份资料实际怎么写 */
function readSpots(ctx: AuditContext, page: Passage, language: string | undefined): { style: DecimalStyle; spots: Measure[] } {
  let commas = commaPages.get(ctx.pages);
  if (!commas) commaPages.set(ctx.pages, commas = new Set([...ctx.pages.values()].filter((p) => usesComma(p.text)).map((p) => p.no)));
  const style = decimalStyle(page.text, language, commas.size > 0);
  let known = spotsOf.get(page);
  if (!known) spotsOf.set(page, known = new Map());
  let spots = known.get(style);
  if (!spots) known.set(style, spots = measures(page.text, { style }));
  return { style, spots };
}

/** 数前面是这些词的，说的是数量，不是零件；拿不准的宁可算数量，由人处理 */
const NOT_PARTS = new RegExp(`^(?:of|is|are|was|were|be|to|and|or|at|by|as|in|on|for|from|than|about|over|under|with|above|below|between|least|most|only|exceed(?:s|ing)?|equals?|approximately|step|claims?|figs?|figures?|tables?|examples?
  |[a-z]*(?:ness|ity|ature|ength|idth|eight|epth|ance)|speeds?|loads?|diameters?|radius|radii|gaps?|forces?|torques?|pressures?|angles?|ratios?|rates?|values?|numbers?|factors?|coefficients?|limits?|mass|stress|strain|modul(?:us|e)|sizes?|pitch|friction|preload|backlash|energy|power|voltage|current|frequency|life|cycles?|counts?|teeth|degrees?|levels?|grades?|class|types?|range|minimum|maximum|min|max|stroke|travel|play|interference|amount
  |[为為是约約至到達达于於第過过超和与與及或在取用以即共每有은는이가을를의에로와과度径徑力量速率距压壓圧比数數值角限差重积積温溫厚长長宽寬幅高深隙级級도력량속률치각수경압])$`.replace(/\s+/g, ''), 'iu');
/** 后面跟着这些的，说的是取值的范围 */
const RANGED = /^\s*(?:以上|以下|以内|未满|未満|이상|이하|미만|or\s+(?:more|less|above|below|higher|lower|greater|over)\b|(?:to|[-~～–至到])\s*\d)/iu;
/** 说明书里至少两次紧跟在同一个零件名后面、没有单位的整数，如 pin 12、销(12)，是附图标号；带字母的如 flange 12 b，读出来的“单位”是那个字母 */
export function isFigureLabel({ value, unit }: Pick<Measure, 'value' | 'unit'>, text: string, spots: Measure[]): boolean {
  if (!Number.isInteger(value) || value < 1 || value > 9999 || (unit !== '1' && !/^[a-z]$/.test(unit))) return false;
  const seen = new Set<string>();
  for (const s of spots) {
    if (s.value !== value || s.unit !== unit || s.symbol || s.unclear || !/^\d/.test(s.text) || RANGED.test(text.slice(s.end, s.end + 20))) continue;
    const [, latin, other] = /(?:([A-Za-z]{3,})|([\p{Script=Han}\p{Script=Katakana}\p{Script=Hangul}ー]))\s*[(（]?$/u.exec(text.slice(Math.max(0, s.at - 40), s.at)) ?? [];
    const name = (latin ?? other)?.toLowerCase();
    if (!name || NOT_PARTS.test(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

const show = (value: number, unit: string) => `${value}${unit === '1' ? '' : ` ${unit}`}`;
const list = (all: string[]) => [...new Set(all)].join('、');

/** 核对一条。只有 problems 和 final 都为空的才能发布 */
export function auditConclusion(claimed: Claimed, ctx: AuditContext): Checked {
  const problems: string[] = [];
  const final: string[] = [];
  const { statement, metric, value, measure } = claimed;

  // 引文和页码。数量在整页上读，再看引文包括了哪几个：只看截下来的一段，35 Nm 会变成 35 N
  const quotes: Checked['quotes'] = [];
  const doubtful: string[] = [];
  interface Source { page: Passage; at: number; text: string; style: DecimalStyle; have: Measure[]; measure: boolean }
  const sources: Source[] = [];
  /** 数在引文里，写在后面的单位却没有包括进来 */
  const halves: string[] = [];
  for (const { page: no, text, measure: forMeasure } of claimed.quotes) {
    const page = ctx.pages.get(no);
    const { style, spots } = page ? readSpots(ctx, page, claimed.language) : { style: 'point' as const, spots: [] };
    const spot = page && locate(page.text, text, spots);
    if (page && spot) {
      if (spot.cut) problems.push(`引文从“${spot.cut}”中间截断，须把数字、正负号和单位抄全`);
      const end = spot.at + spot.text.length;
      const inside = spots.filter((s) => s.at >= spot.at && s.end <= end);
      const have = inside.filter((s) => (s.needs <= end && (s.since ?? s.at) >= spot.at) || s.unit === '1');
      halves.push(...inside.filter((s) => !have.includes(s)).map((s) => page.text.slice(s.since ?? s.at, s.needs)));
      sources.push({ page, at: spot.at, text: spot.text, style, have, measure: Boolean(forMeasure) });
      quotes.push({ page: no, where: ctx.patent ? 'description' : whereOf(ctx.format, page, spot), text: spot.text, ...(forMeasure ? { measure: true } : {}) });
      continue;
    }
    doubtful.push(text);
    if (ctx.patent) {
      problems.push('引文在说明书里找不到，须逐字摘抄');
      continue;
    }
    const label = Number.isFinite(no) ? `所标的${pageName(ctx.format, no)}` : '';
    const others = [...ctx.pages.values()].filter((p) => stripBlank(p.text).includes(stripBlank(text))).map((p) => p.no);
    if (!label) problems.push('引文没有写明页码');
    else if (others.length) problems.push(`引文不在${label}，而在${pageName(ctx.format, others.join('、'))}`);
    else problems.push(`引文在${label}找不到，须逐字摘抄`);
  }
  const main = sources.filter((s) => !s.measure);
  const backing = sources.filter((s) => s.measure);
  if (!claimed.quotes.some((q) => !q.measure)) problems.push('没有来源：没有给出引文和页码');
  if (quotes.some((q) => stripBlank(q.text).length < 6)) problems.push('引文太短，看不出依据');

  // 结论本身
  if (!statement) problems.push('没有写明结论');
  else if (!/\p{Script=Han}/u.test(statement)) problems.push('结论不是中文');
  if (statement.length > 2000 || claimed.conditions.length > 1000 || (measure?.length ?? 0) > 1000) problems.push('结论、适用条件或对应措施太长');
  const known = (kindsOf(ctx) as readonly string[]).includes(claimed.kind);
  if (!known) problems.push(`没有“${claimed.kind}”这个类型`);
  // 与引文所在页和前后两页的全文比：引文可以很短，抄的却是同页别处
  const around = [...new Set(sources.map((s) => s.page.no))].map((no) => words([no - 1, no, no + 1].map((n) => ctx.pages.get(n)?.text ?? '').join('\n')));
  if (!ctx.patent && [statement, claimed.conditions, measure ?? '', metric ?? ''].map(words).some((f) => around.some((o) => copied(f, o)))) problems.push('照抄了原文，须用自己的话概括');

  // 数值和单位。引文分开核对，免得把两处的数和单位拼到一起
  const usable = !doubtful.length && main.length > 0;
  let unit = claimed.unit;
  // 只换写法（如 μm 写成 um），不换算
  const alias = unit ? measures(`1 ${unit}`, { own: true })[0]?.unit : undefined;
  if (alias && isListed(alias)) unit = alias;
  const have = main.flatMap((s) => s.have);
  const clean = have.filter((h) => !h.unclear);
  const vague = (all: Measure[]) => list(all.filter((h) => h.unclear).map((h) => `“${h.text}”${h.unclear}`));
  const inOwn = measures(statement, { own: true });
  /** 已经说过的数，不再重复 */
  const handled = new Set<number>();
  if (value === undefined) {
    if (metric || unit) problems.push('写了指标或单位，却没有数值');
  } else if (!Number.isFinite(value)) {
    problems.push('数值不是一个数；是范围的写进结论，数值、单位和指标都不填');
  } else {
    if (!metric) problems.push('有数值，没有写明指标');
    const found = clean.filter((h) => h.value === value);
    const written = found.find((h) => isListed(h.unit));
    if (usable && !found.length) {
      handled.add(value);
      if (vague(have)) final.push(`原文的数值写法分不清：${vague(have)}`);
      else if (halves.length) problems.push(`引文没有把单位包括进来，须抄到“${list(halves)}”为止`);
      else problems.push(`数值 ${show(value, unit ?? '1')} 不在引文里`);
    }
    if (!unit) {
      if (written) problems.push(`引文里写的是 ${written.text}，单位漏填了`);
      else if (found.length) {
        handled.add(value);
        final.push(`有数值没有单位：原文没有写明 ${value} 的单位`);
      } else problems.push('有数值没有单位');
    } else if (unit === '1') {
      if (written) problems.push(`引文里写的是 ${written.text}，不是没有单位`);
      else if (found.length && !main.some((s) => isDimensionless(value, s.text, { style: s.style }))) {
        handled.add(value);
        final.push(`有数值没有单位：原文没有写明 ${value} 的单位，也看不出是比值或系数`);
      }
    } else if (!isListed(unit)) {
      final.push(`单位 ${unit} 不在允许的单位表内`);
    } else {
      if (found.length && !found.some((h) => h.unit === unit)) problems.push(`引文里没有 ${show(value, unit)}，写的是 ${list(found.map((h) => h.text))}`);
      const metric = unit === 'mph' ? main.flatMap((s) => glosses(s.page.text, readSpots(ctx, s.page, claimed.language).spots).filter((g) => g.other.some((m) => m.value === value && s.have.includes(m))).flatMap((g) => g.metric)) : [];
      if (metric.length) problems.push(`原文公制和英制成对，数值和单位填公制的 ${list(metric.map((m) => m.text))}`);
      const same = inOwn.filter((q) => q.unit === unit);
      if (same.length && !same.some((q) => q.value === value)) problems.push(`结论里写的是 ${list(same.map((q) => q.text))}，与数值 ${show(value, unit)} 不一致`);
    }
  }

  /** 我们写的一栏里的每个数都要有出处，每个单位都要在表内 */
  const verify = (name: string, own: string, from: Source[], where: string) => {
    const found = measures(own, { own: true });
    // 括注的英制须与原文成对：公制和英制都是原文那一处的
    const pairs = glosses(own, found);
    const paired = !pairs.length ? [] : from.flatMap((s) => glosses(s.page.text, readSpots(ctx, s.page, claimed.language).spots).filter((g) => [...g.metric, ...g.other].every((m) => s.have.includes(m))));
    const same = (a: Measure[], b: Measure[]) => a.length === b.length && a.every((m, i) => m.value === b[i]!.value && m.unit === b[i]!.unit);
    const glossed = new Set<Measure>();
    for (const g of pairs) {
      if (paired.some((p) => same(p.metric, g.metric) && same(p.other, g.other))) g.other.forEach((m) => glossed.add(m));
      else if (paired.length) {
        problems.push(`${name}里括注的 ${list(g.other.map((m) => m.text))} 与原文不成对`);
        g.other.forEach((m) => glossed.add(m));
      }
    }
    // 牌号不当作数量，但要与原文相同
    const strange = strangeGrades(own, from.map((s) => s.text));
    if (strange.length) problems.push(`${name}里的牌号 ${list(strange)} 不在${where}`);
    const cited = equationNumbers(own);
    const numbered = new Set(cited.length ? from.flatMap((s) => [...knownEquations(s.page.text)]) : []);
    const lost = cited.filter((n) => !numbered.has(n));
    if (lost.length) problems.push(`${name}里的公式编号 ${list(lost)} 在所引的页里找不到`);
    const [all, missing, foreign, bare, labels] = [from.flatMap((s) => s.have), [] as string[], [] as string[], [] as string[], [] as string[]];
    // 附图标号去掉就能用，退回重写；真的没有单位的，重写也补不出来
    const isLabel = (q: Measure) => ctx.patent && from.some((s) => isFigureLabel(q, s.page.text, readSpots(ctx, s.page, claimed.language).spots));
    for (const q of found) {
      if (q.unclear) {
        problems.push(`${name}里的“${q.text}”写法不清（${q.unclear}），小数用小数点，不分节，乘方写成 10^5`);
        continue;
      }
      if (q.unit !== '1' && !isListed(q.unit) && !glossed.has(q)) {
        if (isLabel(q)) {
          labels.push(q.text);
          continue;
        }
        foreign.push(q.unit);
      }
      if (handled.has(q.value)) continue;
      const matches = all.filter((h) => !h.unclear && h.value === q.value);
      if (!matches.length && vague(all)) final.push(`原文的数值写法分不清：${vague(all)}`);
      else if (!matches.length || (q.unit !== '1' && !matches.some((h) => h.unit === q.unit))) missing.push(q.text.endsWith(q.unit) || q.unit === '1' ? q.text : show(q.value, q.unit));
      else if (q.unit !== '1') continue;
      else if (q.symbol || matches.every((h) => h.symbol)) {
        // 公式里的一项，系数和符号都要与原文相同
        const alike = q.symbol && (matches.some((h) => h.symbol === q.symbol) || from.some((s) => s.have.some((h) => h.value === q.value && !h.symbol && lostSubscript(q.symbol!, s.page.text.slice(h.at, h.at + 40)))));
        if (!alike) problems.push(`${name}里的 ${q.text} 与原文的公式不同，原文是 ${list(matches.map((h) => h.text))}`);
      }
      else if (matches.every((h) => isListed(h.unit))) problems.push(`${name}里的 ${q.text} 漏了单位`);
      else if (matches.every((h) => h.unit !== '1')) foreign.push(...matches.map((h) => h.unit));
      else if (!q.counted && !from.some((s) => isDimensionless(q.value, s.text, { style: s.style }))) (isLabel(q) ? labels : bare).push(q.text);
    }
    if (missing.length) problems.push(halves.length && where === '引文里' ? `${name}里的 ${list(missing)} 不在引文里；引文须把单位抄全，如“${list(halves)}”` : `${name}里的 ${list(missing)} 不在${where}`);
    if (foreign.length) final.push(`单位 ${list(foreign)} 不在允许的单位表内`);
    if (labels.length) problems.push(`${name}里的 ${list(labels)} 像是附图标号：是标号的去掉，只写零件名称；是数量的照原样保留，不要删掉`);
    if (bare.length) final.push(`有数值没有单位：${name}里的 ${list(bare)}`);
  };
  if (usable) {
    verify('结论', statement, main, '引文里');
    // 适用条件常写在同一页的别处，看整页
    verify('适用条件', claimed.conditions, main.map((s) => { const { style, spots } = readSpots(ctx, s.page, claimed.language); 
      if (!ctx.patent) return { ...s, text: s.page.text, style, have: spots };
      // 说明书很长，只看引文附近
      const [from, to] = [s.at - NEARBY, s.at + s.text.length + NEARBY];
      return { ...s, text: s.page.text.slice(Math.max(0, from), to), style, have: spots.filter((h) => h.at >= from && h.end <= to) };
    }), ctx.patent ? '引文附近' : '这一页');
    if (measure && backing.length) verify('对应措施', measure, backing, '引文里');
  } else {
    // 引文还没有对上，括注的先不算错
    const own = `${statement}\n${claimed.conditions}\n${measure ?? ''}`;
    const found = measures(own, { own: true });
    const glossed = new Set(glosses(own, found).flatMap((g) => g.other));
    const foreign = found.filter((q) => q.unit !== '1' && !isListed(q.unit) && !glossed.has(q));
    if (foreign.length) final.push(`单位 ${list(foreign.map((q) => q.unit))} 不在允许的单位表内`);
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
  // 退回去只会让模型编一个
  if (failing && !measure) final.push('原文没有写明对应措施，失效模式不能发布');
  else if (failing && !claimed.quotes.some((q) => q.measure)) problems.push('对应措施没有引文；原文没有写的，required_measure 留空，不要自己补');

  const kind: Kind = known && !unplaced ? (claimed.kind as Kind) : 'mechanism';
  return {
    record: {
      kind, statement, conditions: claimed.conditions || NO_CONDITIONS,
      ...(goodSlots.length ? { applies_to: { component_slots: goodSlots, architectures: [] } } : {}),
      ...(metric ? { metric: metricName(metric, unit) } : {}), ...(value !== undefined && Number.isFinite(value) ? { value } : {}), ...(unit ? { unit } : {}),
      ...(kind === 'failure_mode' && measure ? { required_measure: measure } : {}),
      symptom_tags: kind === 'failure_mode' ? symptoms.filter((s) => !wrongSymptoms.includes(s)) : [], related_records: [],
      ...(quotes.length ? { sources: [...new Set(quotes.map((q) => `${ctx.refId}#${q.where}`))] } : {}),
      credibility: ctx.patent ? PATENT_CREDIBILITY : credibilityOf(ctx.kind, quotes.some((q) => ctx.pages.get(q.page)!.scanned)),
    },
    quotes: [...quotes, ...doubtful.map((text) => ({ page: 0, where: '没有核对上出处', text }))],
    language: claimed.language ?? null,
    problems: [...new Set(problems)], final: [...new Set(final)],
  };
}

/** 存进采集库的一条还原成待核对的样子，写入前再核对一遍 */
export const reclaim = ({ record, quotes, language }: Pick<Checked, 'record' | 'quotes' | 'language'>): Claimed => ({
  kind: record.kind, statement: record.statement, conditions: record.conditions ?? '', metric: record.metric, value: record.value, unit: record.unit,
  slots: record.applies_to?.component_slots ?? [], symptoms: record.symptom_tags ?? [], measure: record.required_measure, quotes, language: language ?? undefined,
});

/** 写进记录的样子；严重度不由模型填，留空 */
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
