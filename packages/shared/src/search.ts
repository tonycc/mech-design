import { PatentOffice } from './countries.ts';

const CJK = '[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\u30fc\\u3000-\\u303f]';
const CJK_BREAK = new RegExp(`(?<=${CJK})\\s+|\\s+(?=${CJK})`, 'gu');

/** 全角转半角、转小写，去掉看不见的字符，各种横线统一；| 留作字段分隔，换成空白 */
const unify = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\s|]+/g, ' ').trim();

/** 入库文本和查询词用同一种写法；紧挨汉字或假名的空白和换行去掉，韩文和英文的空格保留 */
export const normalizeSearch = (text: string) => unify(text).replace(CJK_BREAK, '');

/** 多个字段合成一份检索文本。只用换行隔不开：全文检索会忽略换行，把前后两个字段连起来 */
export const searchText = (parts: (string | null | undefined)[]) =>
  parts.flatMap((p) => (p ? [normalizeSearch(p)] : [])).filter(Boolean).join('\n|\n');

/** 专利号只留字母和数字，带不带空格、逗号、点都能查到 */
export const compactNumber = (text: string) => normalizeSearch(text).replace(/[^a-z0-9]/g, '');

export interface SearchWord {
  word: string;
  /** 同一个词的其他写法。专利号按入库写法查，说明书里引用的专利则是原来的写法，两种都要查 */
  same: string[];
}

const LABEL =
  '(?:(?:(?:专利|專利|公开|公開|公告|申请|申請|授权|授權|出願|登録|특허|공개|등록|출원)+(?:号码|號碼|番号|号|號|번호)?|patent(?: number| no\\.?)?|제)\\s*:?\\s*)?';
const KIND = '(?:[a-z]\\d?(?![a-z\\d])|\\s[abcstuy]\\d(?![a-z\\d]))?';
const END = '(?:\\s?[号號호])?';
const JP_YEAR = new RegExp(`${LABEL}([特実](?:開|开|願|表|公))\\s?(平成?|昭和?)?\\s?(\\d{1,4})\\s?-\\s?(\\d{1,6})(?!\\d)${END}(?:公報)?`, 'g');
const JP_GRANT = new RegExp(`(?:特許|実用新案登録)\\s?(?:番号)?\\s?:?第?\\s?(\\d[\\d,]{5,}\\d)${END}(?:公報)?`, 'g');
const WITH_OFFICE = new RegExp(
  `${LABEL}(?<![a-z])([a-z]{2})(\\s?)(\\d{4} \\d \\d{7}(?:\\.[\\dx])?|\\d{2}/\\d{3},?\\d{3}(?!\\d)|\\d{1,3}(?:[ ,]\\d{3})+(?!\\d)|\\d+(?:[-/]\\d+)*(?:\\.[\\dx](?![a-z\\d]))?)(${KIND})${END}`,
  'g',
);
/** 没有国别时，只认专利号特有的分段方式，普通数字不动 */
const BARE = new RegExp(
  `${LABEL}(?<![a-z\\d.,/-])(\\d{1,3}(?:,\\d{3}){2,}|\\d{2}/\\d{3},\\d{3}|\\d{2}-\\d{4}-\\d{7}|\\d{2}-\\d{7}|\\d{4}-\\d{6}|\\d{12}\\.[\\dx])(?![\\d])(${KIND})${END}`,
  'g',
);
const PLAIN = new RegExp(`${LABEL}(?<![a-z\\d.,/-])(\\d{6,})(?![\\d.,/-])(${KIND})${END}`, 'g');

/** 把输入拆成查询词：先认出专利号，其余按空白、逗号、顿号和分号拆开。没有字母、数字或文字的部分不算词 */
export function searchWords(input: string): SearchWord[] {
  const words = new Map<string, Set<string>>();
  const add = (word: string, same: string[] = []) => {
    const all = words.get(word) ?? new Set();
    for (const s of same.map(normalizeSearch)) if (s !== word) all.add(s);
    words.set(word, all);
    return ' ';
  };
  // 西历年份的序号补足 6 位，平成、昭和年份的不补，与公开号的写法一致
  const jpYear = (year: string, no: string, era = '') => (era ? `jp${era}${year.padStart(2, '0')}${no}` : `jp${year}${no.padStart(6, '0')}`);
  const rest = unify(input)
    .replace(JP_YEAR, (_, type: string, era: string | undefined, year: string, no: string) =>
      add(jpYear(year, no, era ? (era.startsWith('平') ? 'h' : 's') : ''), [`${type}${era ?? ''}${year}-${no}`]),
    )
    .replace(JP_GRANT, (_, no: string) => add(`jp${compactNumber(no)}`, [`特許第${no}号`, `特許第${compactNumber(no)}号`]))
    .replace(WITH_OFFICE, (raw: string, code: string, gap: string, body: string, kind: string) => {
      const digits = compactNumber(body);
      const office = code === 'zl' ? 'cn' : code;
      // “in 100000”这类普通词不合并；真是国别时，拆成两个词也能查到
      const plain = digits === body;
      if (digits.length < 6 || !PatentOffice.safeParse(office.toUpperCase()).success || (gap && plain && code !== 'zl')) return raw;
      const [, year, no] = /^(\d{4})-(\d{1,6})$/.exec(body) ?? [];
      const number = office === 'jp' && year && no ? jpYear(year, no) : office + digits;
      return add(number + kind.trim(), plain ? [] : [`${code}${gap}${body}`, body]);
    })
    .replace(BARE, (_, body: string, kind: string) => add(compactNumber(body) + kind.trim(), [body]))
    .replace(PLAIN, (_, digits: string, kind: string) => add(digits + kind.trim()));
  for (const part of rest.split(/[\s;、]+|(?<!\d),|,(?!\d{3}(?!\d))/)) {
    const word = normalizeSearch(part);
    if (/[\p{L}\p{N}]/u.test(word)) add(word);
  }
  return [...words].map(([word, same]) => ({ word, same: [...same] }));
}
