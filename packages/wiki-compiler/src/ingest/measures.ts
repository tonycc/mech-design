// 从资料原文和结论里读出数量。原文写法各异：小数逗号、科学计数法、范围里只写一次的单位；分不清的如实标明，不猜

import { HARDNESS_SCALES, UNITS } from '@mech-design/shared';
import { COUNTED, SCALE_RANGE, SCALE_WORD, scaleBefore, UNIT_ALIASES, UNIT_WORDS } from '../correct-knowledge.ts';

export interface Measure {
  value: number;
  /** 允许表里的写法；没有写单位的为 1；不在表内的照原文 */
  unit: string;
  text: string;
  /** 从正负号到单位，在原文里的位置 */
  at: number;
  end: number;
  /** 单位写在后面别的数上的，到那个单位为止；引文要包括到这里才算写明了单位 */
  needs: number;
  /** 单位写在表格行首的，从那一行的开头起；硬度范围只在前面写了一次标度的，从标度起；引文要包括这里才算写明了单位 */
  since?: number;
  /** 后面跟着“次”“个”等，是个数或编号 */
  counted: boolean;
  /** 是公式里的系数，后面乘的是这一项符号，不是单位 */
  symbol?: string;
  /** 分不清是多少的原因 */
  unclear?: string;
}
/** 小数怎么写。unsure 表示同一页里两种写法都有，或语种与写法对不上 */
export type DecimalStyle = 'point' | 'comma' | 'unsure';
interface Options {
  style?: DecimalStyle;
  /** 我们自己写的中文：数后面的外文词一律当作单位 */
  own?: boolean;
}

const listed = new Set<string>(UNITS.filter((u) => u !== '1'));
export const isListed = (unit: string) => listed.has(unit);

/** 后面跟着 C 或 F 的是温度，要连着后面的字看，所以不放进 UNIT_ALIASES */
const SPELLINGS: Record<string, string> = { degree: 'deg', degrees: 'deg' };
/** 常见、但不在允许表内的单位；认得出来才能说明原因，也才知道引文有没有把它截断 */
const OTHERS = new Set((
  'ksi psi bar mbar hPa lbf lb lbs oz inch inches ft dm km nm pm mil mils thou t ton tons K F °F C J kJ mJ MW mW hp A mA µA V kV mV Ω kΩ MΩ ohm ohms L l ml mL cc cP cSt St rad mrad kgf gf dyn daN mN MN T mT G Gs H F Wb lx lm cd mol ppm ppb '
  + 'HBS HRBW HK day days d week weeks month months year years yr us μs ns cycles rev MHz GHz rps min-1 s-1 Grad μ'
).split(' ').map((u) => u.normalize('NFKC')));
/** 长的在前 */
const CHINESE = ['转每秒', '转/秒', '公斤力', '千克力', '克力', '吨力', '平方厘米', '立方厘米', '平方米', '立方米', '分米', '千米', '公里', '英里', '纳米', '丝', '毫克', '吨', '英寸', '英尺', '磅', '弧度', '毫升', '升', '转', '天', '周', '年', '月', '日'];

const CHINESE_UNITS = [...Object.keys(UNIT_ALIASES).filter((u) => /\p{Script=Han}/u.test(u)), ...CHINESE].sort((a, b) => b.length - a.length);

const parts = (unit: string) => unit.split(/[·*/.]/).map((p) => p.replace(/\^?-?\d$/, ''));
const direct = (unit: string) => SPELLINGS[unit] ?? UNIT_ALIASES[unit] ?? (listed.has(unit) ? unit : undefined);
/** 合写的逐段换成通用写法再查：mm/second、newton·meters。合起来不在表内的不算认得 */
function known(unit: string): string | undefined {
  const own = direct(unit);
  if (own || !/[·*/\d]/.test(unit)) return own;
  const joined = unit.split(/([·*/])/).map((p) => (p === '*' ? '·' : p.replace(/^([^\d^-]+)/, (name) => direct(name) ?? name))).join('').replace(/\^(?=\d)/g, '');
  const whole = direct(joined);
  return whole && listed.has(whole) ? whole : undefined;
}
/** 上标写法 mm^2 与 mm2 相同 */
const plain = (unit: string) => unit.replace(/\^(?=\d)/g, '');
function unitOf(token: string): { unit: string; sure: boolean } {
  const own = known(token) ?? known(plain(token)) ?? known(token.replaceAll('*', '·')) ?? known(plain(token).replaceAll('*', '·'));
  if (own) return { unit: own, sure: true };
  const compound = /[·*/^]/.test(token) && parts(token).every((p) => p && (known(p) || OTHERS.has(p)));
  return { unit: token, sure: compound || OTHERS.has(token) || OTHERS.has(plain(token)) || /^[A-Za-zμ]+[23]$/.test(token) && Boolean(known(token.slice(0, -1)) || OTHERS.has(token.slice(0, -1))) };
}

/** 硬度标度后面写着试验力或球径：HV30、HV0.3/15、HBW 10/3000。整个照原文留着，不去掉 */
const TESTED = /(?:HV|HK|HBW|HBS|HB)(?:\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?){0,2}| \d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?){1,2})(?![A-Za-z\d])/y;
/** 标度写在前面、数又这么小的，可能是试验力或球径：HV 10、HBW 2.5 */
const TEST_LIMIT: Record<string, number> = { HV: 100, HBW: 10, HB: 10 };
/** 数和标度后面又紧跟着一个数：600 HV 30、600 HV(30)、45 HRC 48～52 */
const NUMBER_NEXT = /^[ \t\u202f]*[(（/-]?[ \t\u202f]*$/;

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿ';
const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉₊₋₍₎';
/** 归一写法并记下每个字在原文的位置。上标写成 ^，下标写成 _，免得 10⁵ 变成 105；分数用 ⁄ 标出 */
function normalize(source: string): { text: string; from: number[]; to: number[] } {
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  let last = '';
  let i = 0;
  for (const c of source) {
    const kind = SUPERSCRIPT.includes(c) ? '^' : SUBSCRIPT.includes(c) ? '_' : '';
    let out = c.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-');
    if (kind) out = kind === last ? out : `${kind}${out}`;
    else if (c !== '⁄' && out.includes('⁄')) out = `⁄${out}`;
    // 细空格只用来分隔千分位；中文逗号隔开的是两个数
    else if ('\u00a0\u2009\u202f'.includes(c)) out = '\u202f';
    else if (c === '，') out = ', ';
    else if ('⋅∙•'.includes(c)) out = '·';
    last = kind;
    for (const x of out) {
      for (let k = 0; k < x.length; k++) {
        from.push(i);
        to.push(i + c.length);
      }
      text += x;
    }
    i += c.length;
  }
  return { text, from, to };
}

const grouped = (list: string[]) => /^\d{1,3}$/.test(list[0]!) && list[0] !== '0' && list.slice(1).every((g) => /^\d{3}$/.test(g));
const SEPARATORS = '分不清是千分位还是小数';
/** 一个数的整数、小数部分是多少；code 表示是章节号、日期之类，不是数量 */
function read(token: string, style: DecimalStyle): { digits: string } | { unclear: string } | 'code' {
  const spaced = token.split(/[ \u202f'’]/);
  if (spaced.length > 1) {
    const [tail, ...decimals] = spaced.at(-1)!.split(/[.,]/);
    const groups = [...spaced.slice(0, -1), tail!];
    // 普通空格也可能隔开两个数
    if (!grouped(groups) || decimals.length > 1 || (token.includes(' ') && !groups[1]!.startsWith('0'))) return { unclear: '分不清是一个数还是几个数' };
    return { digits: `${groups.join('')}${decimals.length ? `.${decimals[0]}` : ''}` };
  }
  const marks = token.replace(/\d/g, '');
  if (!marks) return { digits: token };
  const groups = token.split(/[.,]/);
  if (marks.length === 1) {
    const [whole, rest] = groups as [string, string];
    // 0 开头的只能是小数
    const decimal = { digits: `${whole || '0'}.${rest}` };
    if (/^0?$/.test(whole)) return decimal;
    const either = rest.length === 3 && whole.length <= 3;
    if (marks === '.') return either && style !== 'point' ? { unclear: SEPARATORS } : decimal;
    if (either) return style === 'point' ? { digits: whole + rest } : { unclear: SEPARATORS };
    return style === 'comma' ? decimal : { unclear: '分不清逗号是小数点还是隔开两个数' };
  }
  const mark = marks.at(-1)!;
  if (new Set(marks).size === 1) {
    if (grouped(groups) && !(mark === '.' && style === 'point')) return { digits: groups.join('') };
    return mark === '.' ? 'code' : { unclear: '分不清逗号是不是隔开几个数' };
  }
  if (marks.indexOf(mark) !== marks.length - 1 || !grouped(groups.slice(0, -1))) return { unclear: SEPARATORS };
  return { digits: `${groups.slice(0, -1).join('')}.${groups.at(-1)}` };
}

const EQUATION = String.raw`\(\d+(?:[.-]\d+)*[a-z]?\)`;
/** 公式编号：式(53)、equation (53)、eqs. (53) and (54)。不带括号的只认同一行、后面不跟单位的整数 */
const EQUATIONS = new RegExp(
  `(?:式|方程|(?<![A-Za-z])(?:Eqs?\\.?|Equations?|Formula[es]?|Gl\\.|Gleichung(?:en)?))\\s*${EQUATION}(?:\\s*(?:[-,、和与及至到]|and|or|to|und|bis)\\s*${EQUATION})*`
  + `|(?<![A-Za-z])Equations?[ \\t]+\\d+(?![\\d.,]*\\d)(?!\\s*(?:${[...listed, ...OTHERS].map((u) => u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})(?![A-Za-z]))`, 'gi');
/** 写在公式那一行末尾的编号：r_c=1.1 A sin ψ (56) */
const NUMBERED = new RegExp(`[=≤≥<>≈][^\\n]*(${EQUATION})[ \\t]*$`, 'gm');
const numbersIn = (all: string[]) => all.flatMap((s) => [...s.matchAll(/\d+(?:[.-]\d+)*[a-z]?/gi)].map((n) => n[0].toLowerCase()));
/** 文字里提到的公式编号 */
export const equationNumbers = (source: string): string[] => numbersIn([...normalize(source).text.matchAll(EQUATIONS)].map((m) => m[0]));
/** 原文里有的公式编号，包括公式行末尾标的 */
export const knownEquations = (source: string): Set<string> => new Set([...equationNumbers(source), ...numbersIn([...normalize(source).text.matchAll(NUMBERED)].map((m) => m[1]!))]);

/** 标准号、图表号、章节号、公式编号和日期，不是数量 */
const CODES = [
  EQUATIONS,
  /(?<![A-Za-z])(?:ISO|DIN|EN|GB|JB|HB\/T|JIS|KS|ANSI|ASME|ASTM|SAE|AISI|IEC|BS|NF|UNI|GOST|VDI|AGMA|API)(?:[\s/-]*[A-Z]{1,5})*[\s-]*\d[\d.:/-]*/g,
  /(?<![A-Za-z])HB\s*\d{3,5}-(?:(?:19|20)\d{2}|\d{2})(?![\d.])/g,
  /(?:[图表式]|步骤?|第|(?<![A-Za-z])(?:Fig\.?|Figure|Table|Eq\.?|Section|Step|Page|Chapter|No\.))\s*\d+(?:[.-]\d+)*/gi,
  /\d{4}\s*年(?:\s*\d{1,2}\s*月)?(?:\s*\d{1,2}\s*日)?|\d{1,2}\s*月\s*\d{1,2}\s*日/g,
];
const NUMBER = /(?:\d{1,3}(?:[ \u202f'’]\d{3}(?!\d))+(?:[.,]\d+)?|\d+(?:[.,]\d+)*|[.,]\d+)/y;
const LATIN = '[A-Za-zμΩ°%‰]';
const TOKEN = new RegExp(`1/K(?![A-Za-z])|[°%‰′″'"]?[A-Za-zμΩ]+(?:\\^-?\\d|-1(?![\\d.,])|\\d)?(?:[·*/.]${LATIN}+(?:\\^-?\\d|\\d)?)*|[°%‰′″'"]`, 'y');

/** 单位分开写的：N m、N-m、N·s。“in”只在用连字符或点连着时算英寸，否则多半是介词 */
const SPLIT_UNITS: [RegExp, RegExp][] = ([
  ['[kmM]?N|kgf|gf|lbf?|oz', 'mm|cm|m|ft'],
  ['ft', 'lbf?'],
  ['[kmM]?N|[mk]?Pa', 's'],
  ['[kM]?W|m?A', 'h'],
  ['kg|g', '(?:mm|cm|m)\\^?2'],
] as const).map(([one, two]) => [new RegExp(`^(?:${one})$`), new RegExp(`^(?:\\s?[·*×]\\s?|-|[ \\t\\u202f]*\\n?[ \\t\\u202f]*)(${two})(?![A-Za-zμΩ\\d^])`)]);
const HYPHEN_INCH = /^(?:\s?[·*×]\s?|-)(in)(?![A-Za-z\d^])/;
const INCH_FIRST = /^(?:\s?[·*×]\s?|-)(lbf?|oz)(?![A-Za-z\d^])/;
/** 分开写的负指数或除号：m s^-1、N m/rad */
const DIVIDED = new RegExp(`^(?:[ \\u202f]?[·*]?[ \\u202f]?(${LATIN}+)\\^-(\\d)|/(${LATIN}+(?:\\^?\\d)?))(?![A-Za-z\\d])`);
const NAME = String.raw`[A-Za-zμΩα-ωΑ-Ω]{1,2}_(?:\{[^{}\n]{1,8}\}|[A-Za-z\d]{1,4})`;
const LETTER = String.raw`[A-Za-zμΩα-ωΑ-Ω](?![A-Za-zα-ω_])`;
const CALL = String.raw`(?:sin|cos|tan|cot|log|ln|exp)(?![a-z])(?:\^-?\d)?(?:\s*\(?\s*(?:${NAME}|${LETTER})\s*\)?)?`;
/** 公式里乘在一起的一整项：A sin ψ、m_n cos β */
const TERM = new RegExp(`^(?:${NAME}|${LETTER})(?:\\^-?\\d)?(?:[ \\t]*[·*/]?[ \\t]*(?:${CALL}|${NAME}|${LETTER})(?:\\^-?\\d)?)*`);
const SYMBOL = new RegExp(`^${NAME}`);
const CALLED = /^([A-Za-z])\s*(?:sin|cos|tan|cot|log|ln|exp)(?![a-z])/;
/** 数后面乘的是公式里的符号：带下标的（2.25 m_n），或等号后面、三角和对数函数前面的单个字母（=1.1 A sin ψ）。返回整项 */
function termAt(text: string, at: number, start: number): string | undefined {
  const rest = text.slice(start, start + 80);
  const single = CALLED.exec(rest);
  if (!SYMBOL.test(rest) && !(single && !listed.has(single[1]!) && /[=≤≥<>≈][^;。；\n]*$/.test(text.slice(Math.max(0, at - 60), at)))) return undefined;
  return TERM.exec(rest)?.[0].trimEnd();
}
/** 只是空格、括号和乘号写法不同的算同一项 */
const sameTerm = (term: string) => term.replace(/[\s{}()·*]/g, '');
/** 原文提取时丢了下标标记的：结论写 2.25 m_n，原文是 2.25 m n */
export function lostSubscript(symbol: string, source: string): boolean {
  const [, name, sub] = /^([^_]+)_([^_]+)$/.exec(symbol) ?? [];
  return Boolean(name && sub) && new RegExp(`^[+-]?[\\d.,]+\\s*${name}\\s?${sub}(?![A-Za-z\\d])`).test(normalize(source).text);
}

/** 英文把温度写成 120 degrees C；6 degrees of freedom 说的是个数；300 degrees Kelvin、5 degrees per minute 这些不是角度，照实写出 */
const DEGREES = /^(?:\s+(?:(C(?:elsius)?|centigrade)|(F(?:ahrenheit)?))(?![A-Za-z])|([\s-]+of[\s-]+freedom)(?![A-Za-z])|\s*(\/\s*[A-Za-z]+|per\s+[A-Za-z]+|kelvin(?![A-Za-z])|rankine(?![A-Za-z])))|^[ \t]+([A-Z][A-Za-zé]*)/;
const degreesAfter = (after: string) => /^\s+(?:(celsius|centigrade)|(fahrenheit))(?![A-Za-z])/i.exec(after) ?? DEGREES.exec(after);

/** 材料牌号和机型：7075-T6、EX-53、CH-47。后面跟着单位的是数量 */
const GRADE = /(?<![A-Za-z\d.,-])(?:\d{4}-[A-Z]\d{0,4}|[A-Z]{1,5}-\d{1,4}[A-Z]?)(?![A-Za-z\d^]|[.,]\d|-\d|\s*[%°‰±~])/g;
function gradeSpans(text: string): { at: number; end: number; name: string }[] {
  return [...text.matchAll(GRADE)].map((m) => ({ at: m.index, end: m.index + m[0].length, name: m[0] })).filter(({ end, name }) => {
    // 600 HV-30 里的是试验力
    if ((HARDNESS_SCALES as readonly string[]).includes(name.split('-')[0]!)) return false;
    const rest = text.slice(end).replace(/^[ \t\u202f]{0,2}/, '');
    TOKEN.lastIndex = 0;
    const unit = TOKEN.exec(rest)?.[0];
    if (unit && (unitOf(unit).sure || /^[′″'"]/.test(unit))) return false;
    // “T-5 to 10 mm” 里的是范围
    return !/^(?:to|through|bis)\s+\d/.test(rest) && !CHINESE_UNITS.some((u) => rest.startsWith(u));
  });
}
/** 文字里的牌号，连字符的写法统一 */
export const gradesIn = (source: string): string[] => gradeSpans(normalize(source).text).map((g) => g.name);

/** 写到的牌号里，原文没有的。连字符写成空格或省去的不算 */
export function strangeGrades(written: string, sources: string[]): string[] {
  const all = sources.map((x) => normalize(x).text);
  return [...new Set(gradesIn(written))].filter((g) => {
    const same = new RegExp(`(?<![A-Za-z\\d])${g.replace('-', '[-\\s]*')}(?![A-Za-z\\d])`);
    return !all.some((x) => same.test(x));
  });
}

/** 整个说法才是单位；单独的 revolutions 是圈数，不当作单位 */
const PHRASE = /(?:(revolutions?|revs?\.?)\s+per\s+min(?:ute)?|(miles?)\s+per\s+hour|kilomet(?:er|re)s?\s+per\s+hour)(?![A-Za-z])/iy;
/** 单位要看到真正结束的地方，不能只取前一半。这几种是新收的缩写，与英文全称一样从严：连着不认识的也不取前一半 */
const STRICT = new Set(['cm', 'Pa', 'kPa', 'kHz', 'km/h', 'mph', 'ms', 'kW']);
const isStrict = (token: string) => token in UNIT_WORDS || STRICT.has(known(token) ?? '');
const either = (names: Iterable<string>) => [...new Set(names)].sort((a, b) => b.length - a.length).map((u) => u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|');
const LATIN_UNITS = either([...listed, ...OTHERS, ...Object.keys(UNIT_ALIASES), ...Object.keys(SPELLINGS)].filter((u) => /^[A-Za-zμΩ]+$/.test(u)));
const RAISED = '(?:\\^?(-?\\d))?(?![A-Za-z\\d^])';
/** N / mm、N × m；连字符只在从严时看：newton-meters，可在行末断开 */
const LINKED = new RegExp(`^\\s*([/·×*])\\s*(${LATIN_UNITS})${RAISED}`);
const HYPHENED = new RegExp(`^-(?:[ \\t]*\\n[ \\t]*)?(${LATIN_UNITS})${RAISED}`);
/** 只隔空格的：watt hours、Pa sec。second 也是“第二”，只跟在力、压力和功率后面时算 */
const SPACED = new RegExp(`^\\s+(${either([...Object.keys(UNIT_WORDS), 'mm', 'cm', 'm', 's', 'h', 'sec', 'seconds', 'hour', 'hours', 'hr', 'hrs'])})${RAISED}`);
const SECOND = new RegExp(`^\\s+(second)${RAISED}`);
/** 用词写出的除号和乘方：newtons per millimeter、meters per second squared、kilograms of force */
const PER = new RegExp(`^[\\s-]+per[\\s-]+(?:(square|cubic)\\s+)?(${LATIN}+)(?:\\s+(squared|cubed)|\\^?(-?\\d))?(?![A-Za-z\\d^])`);
const POWER = /^\s+(squared|cubed)(?![A-Za-z])/;
const FORCE = /^[\s-]+(?:of\s+)?force(?![A-Za-z])/;
/** 水柱和汞柱 */
const HEAD = /^\s?(?:H_?2_?O|Hg)(?![A-Za-z])/;
const exponent = (word: string | undefined) => (word === undefined ? '' : /^(?:square|squared)$/.test(word) ? '2' : /^cub/.test(word) ? '3' : word);
/** 中文单位后面还乘除别的单位，或带着乘方：牛顿每米、千瓦时、牛/毫米² */
const CHINESE_MORE = new RegExp(`^(?:(?:\\s*[/·×*・]\\s*|每)(?:${either(CHINESE_UNITS)}|(?:${LATIN_UNITS})(?![A-Za-z]))|\\^-?\\d|[23](?![\\d.,])|[平立]方(?![毫厘分]?米))+`);
const CHINESE_JOINED = /^(?:[毫厘]?米|秒|小时)/;
function chineseUnit(name: string, after: string): { unit: string; length: number } {
  const next = /[牛顿帕瓦]$/.test(name) ? (CHINESE_JOINED.exec(after) ?? (name.endsWith('瓦') ? /^时/.exec(after) : null))?.[0] ?? '' : '';
  const more = next + (CHINESE_MORE.exec(after.slice(next.length))?.[0] ?? '');
  const whole = (name + more).replace(/\s/g, '').replace(/[×*・]/g, '·');
  return { unit: UNIT_ALIASES[whole] ?? whole, length: name.length + more.length };
}

/** 单位后面还连着别的单位时，合起来才是完整的单位；不在表内的照实写出，不能只取前一半 */
function extendUnit(token: string, after: string, phrase: boolean): { token: string; length: number } | undefined {
  let [whole, length] = [token, 0];
  const more = SPLIT_UNITS.filter(([one]) => one.test(token)).map(([, two]) => two.exec(after)).find(Boolean)
    ?? (/^(?:lbf?|oz)$/.test(token) ? HYPHEN_INCH.exec(after) : null)
    ?? (token === 'in' ? INCH_FIRST.exec(after) : null);
  if (more) {
    whole += `·${more[1]}`;
    length += more[0].length;
  }
  const strict = phrase || isStrict(token);
  if (/^(?:k?g|(?:kilo)?grams?)$/i.test(token) && !length) {
    const force = (strict ? FORCE : /^-force(?![A-Za-z])/).exec(after);
    if (force) return { token: `${token}-force`, length: force[0].length };
  }
  for (;;) {
    const rest = after.slice(length);
    const divided = DIVIDED.exec(rest);
    const name = divided?.[1] ?? divided?.[3];
    if (divided && name && (known(name) || known(plain(name)) || OTHERS.has(name) || OTHERS.has(plain(name)))) {
      whole += `/${name}${divided[2] && divided[2] !== '1' ? divided[2] : ''}`;
      length += divided[0].length;
      continue;
    }
    const linked = LINKED.exec(rest);
    if (linked) {
      whole += `${linked[1] === '/' ? '/' : '·'}${linked[2]}${linked[3] ?? ''}`;
      length += linked[0].length;
      continue;
    }
    const per = PER.exec(rest);
    const next = per && `${whole}/${per[2]}${exponent(per[1] ?? per[3] ?? per[4])}`;
    // “每齿”“每转”这类合起来不在表内的，以前就收的缩写照旧只取前面
    if (next && (strict || isListed(known(next) ?? ''))) {
      whole = next;
      length += per[0].length;
      continue;
    }
    if (!strict) break;
    const joined = HYPHENED.exec(rest) ?? SPACED.exec(rest) ?? (/^(?:[kKmMgG].*)?(?:[Nn]ewton|[Pp]a|[Ww])/.test(token) ? SECOND.exec(rest) : null);
    const tail = joined ? null : POWER.exec(rest) ?? HEAD.exec(rest) ?? /^\^-?\d/.exec(rest) ?? (token === 'ms' ? /^-2(?![\d.,]|\s*ms)/.exec(rest) : null);
    if (!joined && !tail) break;
    whole += joined ? `·${joined[1]}${joined[2] ?? ''}` : exponent(tail![1]) || tail![0].trim();
    length += (joined ?? tail)![0].length;
  }
  return length ? { token: whole, length } : undefined;
}

/** 归一后只有一个字符、换行后仍认得准的写法。second 也是“第二”，sec. 也是“节”；“% Elongation” 是下一行的名称 */
const WRAPPED = /^(?:%(?!\s*[A-Z])|(?:percent|hours?|hrs?|seconds|newtons?|met(?:er|re)s?|grams?|watts?)(?![A-Za-z])|小时)/;

/** 连接两个数的写法：范围、公差和并列；后一个数写了单位，前一个是同样的单位 */
const JOINED = /^\s*(?:[-~〜±、]|\+\/-|(?:,\s*)?(?:to|and|or|through|bis|und|oder|à|et|ou)(?![A-Za-z])|[至到和与或及])\s*$/iu;
/** 并列时前面几个之间的逗号；单独的逗号隔开的可能是两件事 */
const LISTED = /^\s*,\s*$/;

/** 文字里的数量，按先后排列 */
export function measures(source: string, { style = 'point', own = false }: Options = {}): Measure[] {
  const { text, from, to } = normalize(source);
  const codes = [...CODES.flatMap((r) => [...text.matchAll(r)].map((m) => ({ at: m.index, end: m.index + m[0].length }))), ...gradeSpans(text)];
  const stickAt = (r: RegExp, i: number) => { r.lastIndex = i; return r.exec(text); };
  interface Raw { value: number; unit: string; at: number; digits: number; end: number; needs: number; since?: number; counted: boolean; symbol?: string; scaled?: number; unclear?: string }
  const found: Raw[] = [];
  /** 上一个数量到这里为止 */
  let done = 0;
  for (let i = 0; i < text.length;) {
    const m = stickAt(NUMBER, i);
    if (!m) { i++; continue; }
    const code = codes.find((c) => i >= c.at && i < c.end);
    if (code) { i = done = code.end; continue; }
    const before = text[i - 1] ?? '';
    let end = i + m[0].length;
    const scale = scaleBefore(text.slice(done, i), Number(m[0].replace(',', '.')), text.slice(end, end + 20));
    // M8、H7、x_1 和不属于数的上标
    if (i > done && !scale && /[A-Za-zμΩ_^]/.test(before) && !(/[xX]/.test(before) && i - 1 === done)) {
      i = /^[\w.-]*/.exec(text.slice(i))!.index + i + /^\w*(?:[-./]\w+)*/.exec(text.slice(i))![0].length;
      done = i;
      continue;
    }
    const got = read(m[0], style);
    if (got === 'code') { i = done = end; continue; }
    let unclear = 'unclear' in got ? got.unclear : undefined;
    let digits = 'digits' in got ? got.digits : '0';
    const rest = () => text.slice(end, end + 40);
    const power = /^\s*[×xX·*]\s*10\s*(?:\^|\*\*)\s*\(?([+-]?\d+)\)?/.exec(rest());
    const e = /^[eE]([+-]?\d+)(?![A-Za-z\d])/.exec(rest());
    const raised = /^(?:\^|\*\*)\s*\(?([+-]?\d+)\)?/.exec(rest());
    const lost = /^\s*[×xX·*]\s*10\s?[+-]?\d+/.exec(rest());
    if (power ?? e) {
      digits += `e${(power ?? e)![1]}`;
      end += (power ?? e)![0].length;
    } else if (raised) {
      if (m[0] === '10') digits = `1e${raised[1]}`;
      else unclear ??= '分不清右上角的数字是乘方还是注释';
      end += raised[0].length;
    } else if (lost) {
      unclear ??= '10 后面的上标没有识别出来';
      end += lost[0].length;
    } else if (m[0] === '10' && /^ [+-]?\d{1,2}(?![\d.,]| \d)/.test(rest()) && !/\d\s*$/.test(text.slice(0, i))) {
      unclear ??= '分不清是 10 的几次方还是两个数';
      end += /^ [+-]?\d+/.exec(rest())![0].length;
    } else if (m[0] === '10' && /^-\d(?![\d.,])/.test(rest())) {
      unclear ??= '分不清是 10 的负几次方还是一个范围';
      end += 2;
    }
    const fraction = /^\s?⁄\s?\d+|^\/\d+(?![\d.]*\s*\/)/.exec(rest());
    if (fraction || before === '⁄') {
      unclear ??= '是分数';
      end += fraction?.[0].length ?? 0;
      for (let more; (more = /^⁄\d+/.exec(rest())); end += more[0].length);
    }
    const digitsEnd = end;

    let at = i;
    let negative = false;
    if (/[+-]/.test(before) && i - 1 >= done && !(i - 1 === done && found.length) && !/[\w%)\]]/.test(text[i - 2] ?? '')) {
      negative = before === '-';
      at--;
    }

    // 单位。换行以后的只认常用的，免得把下一行的开头当成单位
    let unit = '1';
    const gap = /^(?:[ \t]*\n[ \t]*|[ \t\u202f]{0,2})/.exec(text.slice(end))![0];
    const start = end + gap.length;
    const chinese = CHINESE_UNITS.find((u) => text.startsWith(u, start));
    const term = chinese || gap.includes('\n') ? undefined : termAt(text, i, start);
    const tested = chinese || gap.includes('\n') ? undefined : stickAt(TESTED, start)?.[0];
    const phrase = chinese || tested ? undefined : stickAt(PHRASE, start);
    let token = term ? undefined : chinese ?? tested ?? phrase?.[0] ?? stickAt(TOKEN, start)?.[0];
    let compound: string | undefined;
    if (token && !chinese && !tested && !phrase && !unitOf(token).sure) {
      // “5 mm.The next” 这样少了空格的，取前面认得的一段
      const cut = token.split('.')[0]!;
      const dotted = token.replaceAll('.', '·');
      // newton.meter 是一个单位
      if (token.split('.').every((p) => p in UNIT_WORDS)) compound = dotted;
      else if (cut && cut !== token && unitOf(cut).sure) token = cut;
    }
    if (token) {
      const han = chinese ? chineseUnit(chinese, text.slice(start + chinese.length, start + chinese.length + 40)) : undefined;
      if (han) token = text.slice(start, start + han.length);
      const { unit: name, sure } = han ? { unit: han.unit, sure: true } : tested ? { unit: tested.replace(' ', ''), sure: true } : phrase ? { unit: phrase[1] ? 'rpm' : phrase[2] ? 'mph' : 'km/h', sure: true } : unitOf(compound ?? token);
      const glued = !gap;
      const upper = /^[A-Z]/.test(token);
      const wrapped = gap.includes('\n');
      if (!sure && glued && upper) { i = done = start + /^\w*(?:[-./]\w+)*/.exec(text.slice(start))![0].length; continue; }
      // 后面还有字的 in 是介词
      // 动词：the valve 12 meters the flow
      const verb = /^met(?:er|re)s$/.test(token) && /^\s+(?:the|an?|out)(?![A-Za-z])/.test(text.slice(start + token.length));
      const preposition = token === 'in' && /^\s+[A-Za-z]/.test(text.slice(start + 2));
      const isUnit = wrapped ? listed.has(name) && (name.length > 1 || WRAPPED.test(text.slice(start)))
        : sure || (token === 'in' && !preposition) || /^[′″'"]/.test(token) && glued || (!/^[′″'"]/.test(token) && (glued || (own && !/^[A-Z][A-Z\d-]+$/.test(token))));
      const degrees = /^degrees?$/i.test(token) ? degreesAfter(text.slice(start + token.length, start + 60)) : null;
      if (isUnit && !verb && !degrees?.[3]) {
        unit = degrees ? (degrees[1] ? 'degC' : degrees[2] ? '°F' : `degrees ${(degrees[4] ?? degrees[5])!.trim()}`) : name;
        end = start + token.length + (degrees?.[0].length ?? 0);
        const longer = chinese || tested || degrees ? undefined : extendUnit(phrase ? name : compound ?? token, text.slice(end, end + 60), Boolean(phrase));
        if (longer) {
          unit = unitOf(longer.token).unit;
          end += longer.length;
        }
      }
    }
    if (term) end = start + term.length;
    // “温度 - 20 degC” 里的横线可能是负号
    if (!negative && unit === 'degC' && /(?:^|[^\d\s)%])\s*-\s+$/.test(text.slice(Math.max(done, i - 6), i))) unclear ??= '分不清前面的横线是不是负号';
    const counted = unit === '1' && COUNTED.test(text.slice(end));
    const value = Number(`${negative ? '-' : ''}${digits}`);
    let scaled: number | undefined;
    if (scale && !term && (unit === '1' || SCALE_WORD.test(text.slice(digitsEnd, end + 1)))) {
      unit = scale.unit;
      at = scaled = i - scale.length;
      if (value <= (TEST_LIMIT[unit] ?? 0)) unclear ??= '分不清是硬度还是试验力';
    }
    found.push({ value, unit, at, digits: digitsEnd, end, needs: end, counted, ...(scaled === undefined ? {} : { scaled }), ...(term ? { symbol: sameTerm(term) } : {}), ...(unclear ? { unclear } : {}) });
    i = done = Math.max(end, i + 1);
  }
  // 标度写在前面的范围：HRC58~62
  for (const [i, next] of found.entries()) {
    const mine = found[i - 1];
    if (mine?.scaled !== undefined && next.unit === '1' && !next.counted && !next.symbol && SCALE_RANGE.test(text.slice(mine.digits, next.at))) Object.assign(next, { unit: mine.unit, scaled: mine.scaled, since: mine.scaled });
  }
  let joined = false;
  for (let i = found.length - 2; i >= 0; i--) {
    const [mine, next] = [found[i]!, found[i + 1]!];
    if (mine.unit !== '1') { joined = false; continue; }
    const between = text.slice(mine.digits, next.at);
    // 标度写在后一个数前面的，只管后面：齿数为 20、HRC58
    const linked: boolean = next.scaled === undefined && (JOINED.test(between) || (joined && LISTED.test(between)) || (between === '/' && next.value < 0));
    joined = linked && (next.unit !== '1' || next.counted);
    if (joined) Object.assign(mine, { unit: next.unit, counted: next.counted, needs: next.needs });
  }
  for (const [i, next] of found.entries()) {
    const mine = found[i - 1];
    if (!mine || mine.scaled !== undefined || !(HARDNESS_SCALES as readonly string[]).includes(mine.unit) || next.unit !== '1' || next.counted) continue;
    const between = text.slice(mine.end, next.at);
    // 换行以后的多半是下一条的编号；只有一个数就结束的才可能是试验力
    const wrapped = /^\s*\n\s*$/.test(between) && !mine.unit.startsWith('HR') && /^\s*(?:[。；;，,]|$)/.test(text.slice(next.end));
    if (NUMBER_NEXT.test(between) || wrapped) mine.unclear ??= '标度后面还有一个数，分不清是试验力还是另一个硬度';
  }
  if (!own) for (const row of tableRows(text)) {
    for (const f of found) {
      if (f.unit !== '1' || f.counted || f.symbol) continue;
      const cell = row.cells.find((c) => f.at >= c.at && f.end <= c.end);
      const unit = cell && (f.at < cell.split ? row.unit : row.other);
      if (unit) Object.assign(f, { unit, since: row.at });
    }
  }
  return found.map(({ digits, since, scaled: _, ...f }) => ({
    ...f, text: text.slice(f.at, f.end), at: from[f.at]!, end: to[f.end - 1]!, needs: to[f.needs - 1]!, ...(since === undefined ? {} : { since: from[since]! }),
  }));
}

/** 整个是一个单位的才算，cm/cm °C 这样只认得一半的不算 */
function wholeUnit(written: string): string | undefined {
  const name = written.trim();
  if (!/^[A-Za-zμΩ°%‰]/.test(name)) return undefined;
  const [only, ...more] = measures(`1 ${name}`);
  return only && !more.length && only.unit !== '1' && only.text === `1 ${name}`.normalize('NFKC') ? only.unit : undefined;
}
/** 单元格里只有一个数，可带公差、范围和括注：69 (10 000) */
const CELL = /^\s*[<>≤≥~≈]?\s*[+-]?\d[\d.,\u202f ]*(?:(?:-|~|±|\+\/-|to)\s*\d[\d.,\u202f ]*)?(\([<>≤≥~≈+-]?\s*\d[\d.,\u202f ~-]*\))?\s*$/;
const SCALED = /[×^]|(?<![A-Za-z])[xX]\s*10|10\s*-\s*\d|\b(?:thousands?|millions?|hundreds?)\b|[千万亿倍]/i;
/** 单位写在名称后面：Yield strength, MPa (psi)、弹性模量（GPa） */
const LABEL_UNIT = /(?:,\s*([^,()[\]]+?)\s*(?:\(([^()]+)\))?|[([]([^()[\]]+)[)\]])\s*$/;
const CONDITION = /°|%|\b(?:temp(?:erature)?|time|speed|load|method|standard|test|spec(?:ification)?|no|notes?|thickness|size|qty|quantity|number)\b|温度|时间|转速|速度|载荷|方法|标准|试验|编号|序号|数量|备注|厚度|尺寸/i;
/** 这一列另有含义：表头自己写了单位，或是温度、试验方法等条件，不是行首那一项的数 */
function isOwnColumn(header: string): boolean {
  const [, listedUnit, , bracketed] = LABEL_UNIT.exec(header) ?? [];
  return CONDITION.test(header) || wholeUnit(listedUnit ?? bracketed ?? '') !== undefined;
}
/** 同一张表里在这一行上面的各行 */
function rowsAbove(text: string, at: number): string[][] {
  const rows: string[][] = [];
  for (const line of text.slice(0, at).split('\n').slice(0, -1).reverse()) {
    if (!line.includes('|')) break;
    rows.push(line.split('|').map((c) => c.trim()));
  }
  return rows;
}
interface Row { at: number; unit: string; other: string | undefined; cells: { at: number; end: number; split: number }[] }
/** 单位写在行首的表格行：Yield strength, MPa (psi) | 69 (10 000) | 81 (11 800)。括号里的数用括号里的单位 */
function tableRows(text: string): Row[] {
  return [...text.matchAll(/^[^\n|]*[A-Za-z\p{L}][^\n|]*\|[^\n]*$/gmu)].flatMap((m) => {
    const [label, ...rest] = m[0].split('|') as [string, ...string[]];
    // 名称里写着倍率的，格子里的数还要再乘
    if (SCALED.test(label)) return [];
    const [, listedUnit, second, bracketed] = LABEL_UNIT.exec(label.trim()) ?? [];
    const unit = wholeUnit(listedUnit ?? bracketed ?? '');
    const other = second === undefined ? undefined : wholeUnit(second);
    if (!unit || !isListed(unit) || (second !== undefined && !other)) return [];
    // “Number of teeth, N”“Module (m)” 里的是符号，“Number of teeth, min” 里的是最少，Pa 也常是许用载荷的符号；与英制成对的才确定是单位
    if (/^(?:[A-Za-z]|min|Pa)$/.test(unit) && !(other && IMPERIAL[unit]?.includes(other))) return [];
    let at = m.index + label.length + 1;
    const above = rowsAbove(text, m.index);
    const cells = rest.flatMap((cell, i) => {
      const start = at;
      at += cell.length + 1;
      const fits = CELL.exec(cell);
      return fits && (!fits[1] || other) && !above.some((r) => isOwnColumn(r[i + 1] ?? '')) ? [{ at: start, end: start + cell.length, split: fits[1] ? start + cell.lastIndexOf('(') : start + cell.length }] : [];
    });
    return [{ at: m.index, unit, other, cells }];
  });
}

/** 公制与英制的对应单位，只认这些配对 */
const LENGTHS = ['in', 'inch', 'inches', 'ft', 'mil', 'mils', 'thou'];
const TORQUES = ['ft·lbf', 'ft·lb', 'lbf·ft', 'lb·ft', 'in·lbf', 'in·lb', 'lbf·in', 'lb·in', 'in·oz', 'oz·in'];
const IMPERIAL: Record<string, string[]> = {
  degC: ['°F', 'F'], mm: LENGTHS, um: LENGTHS, cm: LENGTHS, m: LENGTHS, mm2: ['in2'], mm3: ['in3'], Pa: ['psi'], kPa: ['psi'], MPa: ['psi', 'ksi'], GPa: ['psi', 'ksi'], N: ['lbf', 'lb', 'lbs'], kN: ['lbf', 'lb', 'lbs'],
  'N·m': TORQUES, 'N·mm': TORQUES, 'N/mm': ['lbf/in', 'lb/in'], g: ['oz', 'lb', 'lbs'], kg: ['oz', 'lb', 'lbs'], W: ['hp'], kW: ['hp'], 'km/h': ['mph'], 'm/s': ['ft/s', 'ft/min', 'mph'],
};
/** 公制后面括注的英制，如 121 °C (250 °F)、71 到 149 °C（160 到 300 °F）。原文先写英制的也算一对 */
export interface Gloss { metric: Measure[]; other: Measure[] }
export function glosses(source: string, all: Measure[]): Gloss[] {
  const between = (a: Measure, b: Measure) => normalize(source.slice(a.end, b.at)).text;
  const linked = (a: Measure, b: Measure) => a.unit === b.unit && (JOINED.test(between(a, b)) || LISTED.test(between(a, b)));
  return [...source.matchAll(/[(（]([^()（）]*)[)）]/g)].flatMap((m) => {
    const [open, close] = [m.index + 1, m.index + m[0].length - 1];
    const inside = all.filter((x) => x.at >= open && x.end <= close);
    if (!inside.length || source.slice(open, inside[0]!.at).trim() || !/^\s*\.?\s*$/.test(source.slice(inside.at(-1)!.end, close)) || inside.some((x, i) => i > 0 && !linked(inside[i - 1]!, x))) return [];
    let at = all.findLastIndex((x) => x.end <= m.index);
    if (at < 0 || source.slice(all[at]!.end, m.index).trim()) return [];
    let before = [all[at]!];
    while (at > 0 && linked(all[at - 1]!, before[0]!)) before.unshift(all[--at]!);
    // 带公差的，括注的是标称值
    if (inside.length === 1 && before.length === 2 && /^\s*(?:±|\+\/-)\s*$/.test(between(before[0]!, before[1]!))) before = [before[0]!];
    if (before.length !== inside.length || [...inside, ...before].some((x) => x.unclear)) return [];
    const [near, far] = [before[0]!.unit, inside[0]!.unit].map(plain) as [string, string];
    return IMPERIAL[near]?.includes(far) ? [{ metric: before, other: inside }] : IMPERIAL[far]?.includes(near) ? [{ metric: inside, other: before }] : [];
  });
}

const COMMA_LANGUAGES = new Set(['de', 'fr', 'es', 'it', 'nl', 'pt', 'ru', 'pl', 'cs', 'sk', 'sl', 'hr', 'sv', 'da', 'nb', 'nn', 'no', 'fi', 'hu', 'tr', 'ro', 'bg', 'uk', 'el']);
const UNITS_PATTERN = [...listed].map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const COMMA_USED = new RegExp(`(?<![\\d.,])(?:0,\\d+|\\d+,\\d{1,2}\\s?(?:${UNITS_PATTERN})(?![A-Za-z]))`);
const POINT_USED = new RegExp(`(?<![\\d.,])(?:0\\.\\d+|\\d+\\.\\d{1,2})\\s?(?:${UNITS_PATTERN})(?![A-Za-z])`);
/** 有没有用逗号写的小数 */
export const usesComma = (text: string) => COMMA_USED.test(normalize(text).text);
/** 这一页的小数怎么写：看语种，再看带单位的数实际是怎么写的；对不上或没有依据的算分不清。elsewhere 表示这份资料里有用逗号写的小数 */
export function decimalStyle(page: string, language?: string | null, elsewhere = false): DecimalStyle {
  const { text } = normalize(page);
  const [comma, point] = [COMMA_USED.test(text), POINT_USED.test(text)];
  if (comma && point) return 'unsure';
  const usual = language ? (COMMA_LANGUAGES.has(language) ? 'comma' : 'point') : undefined;
  if (comma || point) return !usual || usual === (comma ? 'comma' : 'point') ? (comma ? 'comma' : 'point') : 'unsure';
  return usual === 'point' && elsewhere ? 'unsure' : (usual ?? 'unsure');
}

/** 原文里没有单位、本来就没有量纲的说法 */
const DIMENSIONLESS = /比(?!较|如|起)|系数|係数|因数|因子|倍|齿数|歯数|个数|件数|次数|圈数|级数|效率|\b(?:ratio|coefficient|factor|efficiency|number of|times|teeth)\b/iu;
/** 复数也常作“因素”讲，换行的又可能是表格，所以只认紧接着数值的：contact ratios of 1.2 to 1.6、ratio greater\nthan 2 */
const RATIO_OF = /\b(?:ratios?|coefficients?|factors?|efficienc(?:y|ies)) (?:(?:is|are|was|were) )?(?:of|is|are|from|between|above|below|over|under|up to|at least|equal to|exceeding|(?:greater|less|higher|lower|larger|smaller) than) (?:[\d.,]+ ?(?:to|and|or|-|~) ?)?$/i;
/** 在这个数旁边写明了它是比值、系数或个数；只看同一个分句 */
export function isDimensionless(value: number, source: string, options: Options): boolean {
  return measures(source, options).some((q) => {
    if (q.value !== value || q.unit !== '1' || q.unclear || q.symbol) return false;
    if (q.counted) return true;
    const before = source.slice(Math.max(0, q.at - 60), q.at).split(/[;。；,，\n]|\.\s/).at(-1)!;
    const after = source.slice(q.end, q.end + 20).split(/[;。；,，\n]|\.\s/)[0]!;
    return DIMENSIONLESS.test(before) || DIMENSIONLESS.test(after) || RATIO_OF.test(normalize(source.slice(Math.max(0, q.at - 60), q.at)).text.replace(/\s+/g, ' '));
  });
}
