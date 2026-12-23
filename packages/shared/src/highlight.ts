// 浏览器也直接引用这个文件，不要在这里引入其他模块

const DASH = /[\u2010-\u2015\u2212]/g;
const unify = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(DASH, '-').replace(/[\s|]/g, ' ');
/** 一个字连同它的附加符号，如半角假名的浊点、拆开写的韩文字母，要合在一起才能统一写法 */
const LETTER = /[\u1100-\u11ff]+|\P{M}[\p{M}\uff9e\uff9f]*|\p{M}+/gu;

/** 检索按统一写法匹配：全角与半角、大小写、横线写法不同都算同一个字，原文里还可能多出空白和看不见的字符 */
function pattern(word: string): string {
  return [...unify(word)].map((c) => (c === ' ' ? ' +' : c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))).join(' *');
}

/** 命中处在原文里的起止位置 */
function* find(text: string, words: string[]): Generator<[number, number]> {
  const sorted = [...new Set(words)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!sorted.length) return;
  let plain = '';
  // 统一写法后每个字符来自原文的哪一段
  const from: number[] = [];
  const to: number[] = [];
  for (const { 0: letter, index } of text.matchAll(LETTER)) {
    const same = unify(letter);
    plain += same;
    for (let i = 0; i < same.length; i++) {
      from.push(index);
      to.push(index + letter.length);
    }
  }
  let end = 0;
  for (const m of plain.matchAll(new RegExp(sorted.map(pattern).join('|'), 'gu'))) {
    if (!m[0]) continue;
    const start = Math.max(end, from[m.index]!);
    end = to[m.index + m[0].length - 1]!;
    if (end > start) yield [start, end];
  }
}

/** 把原文分成命中和没命中的段，拼起来等于原文 */
export function markWords(text: string, words: string[]): { text: string; hit: boolean }[] {
  const parts: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [start, end] of find(text, words)) {
    if (start > at) parts.push({ text: text.slice(at, start), hit: false });
    parts.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

/** 截取第一处命中的前后文；原文里对不上时返回 null */
export function excerpt(text: string, words: string[], before = 50, after = 130): string | null {
  const [hit] = find(text, words);
  if (!hit) return null;
  const start = Math.max(0, hit[0] - before);
  const end = Math.min(text.length, hit[0] + after);
  return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}
