const CJK = '[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\u30fc\\u3000-\\u303f]';
const CJK_BREAK = new RegExp(`(?<=${CJK})\\s+|\\s+(?=${CJK})`, 'gu');

/** 入库文本和查询词用同一种写法：全角转半角、转小写、空白并为一个；紧挨汉字或假名的空白和换行去掉，韩文和英文的空格保留 */
export const normalizeSearch = (text: string) => text.normalize('NFKC').toLowerCase().replace(CJK_BREAK, '').replace(/\s+/g, ' ').trim();

/** 多个字段合成一份检索文本。字段之间换行隔开，查询词里不会有换行，所以不会跨字段命中 */
export const searchText = (parts: (string | null | undefined)[]) =>
  parts.flatMap((p) => (p ? [normalizeSearch(p)] : [])).filter(Boolean).join('\n');

/** 专利号只留字母和数字，带不带空格、逗号、点都能查到 */
export const compactNumber = (text: string) => normalizeSearch(text).replace(/[^a-z0-9]/g, '');

const PATENT_NUMBER = /^[a-z]{0,2}\d{6,}[a-z]?\d?$/;

/** 把输入拆成查询词；整句是专利号时作为一个词。没有字母、数字或文字的部分不算词 */
export function searchWords(input: string): string[] {
  const number = compactNumber(input);
  if (PATENT_NUMBER.test(number) && !/[^\x20-\x7e]/.test(input.normalize('NFKC'))) return [number];
  return [...new Set(input.split(/\s+/).map(normalizeSearch).filter((w) => /[\p{L}\p{N}]/u.test(w)))];
}
