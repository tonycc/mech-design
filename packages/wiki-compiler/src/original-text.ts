// 只做能从文字本身判断的核对：语种对不对、所引编号有没有漏

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

const ENGLISH = /\b(?:the|of|and|is|are|wherein|comprising|claims?|according|which|with|to|by)\b/giu;
const OTHER_WESTERN = /(?<!\p{L})(?:der|die|das|und|ist|sind|ein|eine|einen|einem|einer|mit|nach|wobei|dem|den|des|von|zum|zur|anspruch|le|la|les|et|est|une?|selon|dans|avec|du|revendications?|el|los|las|una|con|il|gli|che|per|het|een|van)(?!\p{L})/giu;
/** 是不是英文。只数常用虚词，短句也能判断 */
export const looksEnglish = (text: string): boolean => count(text, ENGLISH) > count(text, OTHER_WESTERN);

/** 原文是否像所标的语种；返回不符的原因。用来拦下公开网站的机器翻译 */
export function languageProblem(text: string, language: string): string | undefined {
  const han = count(text, /\p{Script=Han}/gu);
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hangul = count(text, /\p{Script=Hangul}/gu);
  const latin = count(text, /\p{Script=Latin}/gu);
  const total = han + kana + hangul + latin;
  if (total === 0) return undefined;
  const mostly = (n: number) => n > total / 2;
  const base = language.split('-')[0];
  if (base === 'zh') return mostly(han) && kana < han / 10 ? undefined : '不像中文';
  if (base === 'ja') return kana > 0 && mostly(han + kana) ? undefined : '不像日文';
  if (base === 'ko') return mostly(hangul) ? undefined : '不像韩文';
  if (!mostly(latin)) return `不像 ${language}`;
  return base !== 'en' && looksEnglish(text) ? '像是英文译本' : undefined;
}

/** 各局授权文本使用的语种；没列出的国家不限定 */
const OFFICE_LANGUAGES: Record<string, readonly string[]> = {
  CN: ['zh'], TW: ['zh'], JP: ['ja'], KR: ['ko'], US: ['en'], GB: ['en'], DE: ['de'], EP: ['en', 'de', 'fr'],
};

export const officeUses = (office: string, language: string): boolean =>
  OFFICE_LANGUAGES[office]?.includes(language.split('-')[0]!) ?? true;

/** 原文是否像该局使用的任一语种；没列出的国家不检查 */
export function officeLanguageProblem(text: string, office: string): string | undefined {
  const problems = (OFFICE_LANGUAGES[office] ?? []).map((l) => languageProblem(text, l));
  return problems.includes(undefined) ? undefined : problems[0];
}

const RANGE = '(?:to|through|bis|至|到|から|乃至|ないし|내지|[-–~〜])';
const PAIR = '(?:or|and|oder|und|或|和|又は|または|及び|또는|및)';
/** # 表示编号，@ 表示连接词，空格表示可有可无的空白 */
const MENTIONS = [
  'claims? # @ #',
  'Anspr(?:uch|üche|üchen|uches) # @ #',
  '(?:权利要求|權利要求|請求項|请求项|申請專利範圍) 第? # 項? @ (?:权利要求|權利要求|請求項|请求项)? 第? #',
  '제 # 항 @ 제 # 항',
];
const compile = (op: string) =>
  MENTIONS.map((p) => new RegExp(p.replaceAll(' ', '\\s*').replaceAll('#', '(\\d+)').replace('@', op), 'giu'));
const RANGES = compile(RANGE);
const PAIRS = compile(PAIR);

/** 原文以“1 至 3”“1 或 2”这类写法引用的权利要求编号。其他写法由提取程序负责，这里只用来发现漏记 */
export function mentionedClaims(text: string): Set<number> {
  const normalized = text.normalize('NFKC');
  const out = new Set<number>();
  const pairs = (patterns: RegExp[]) =>
    patterns.flatMap((p) => [...normalized.matchAll(p)].map((m): [number, number] => [Number(m[1]), Number(m[2])]));
  for (const [from, to] of pairs(RANGES)) for (let n = from; n <= to && n - from < 200; n++) out.add(n);
  for (const pair of pairs(PAIRS)) for (const n of pair) out.add(n);
  return out;
}
