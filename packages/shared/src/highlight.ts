// 浏览器也直接引用这个文件，不要在这里引入其他模块

/** 检索按规范化后的文本匹配，原文里可能多出空白、换行、看不见的字符，横线写法也可能不同 */
function pattern(word: string): string {
  return [...word]
    .map((c) => (c === ' ' ? '\\s+' : c === '-' ? '[-\\u2010-\\u2015\\u2212]' : c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')))
    .join('[\\s\\p{Cf}]*');
}

function finder(words: string[]): RegExp | undefined {
  const sorted = [...new Set(words)].filter(Boolean).sort((a, b) => b.length - a.length);
  return sorted.length ? new RegExp(sorted.map(pattern).join('|'), 'giu') : undefined;
}

/** 把原文分成命中和没命中的段，拼起来等于原文 */
export function markWords(text: string, words: string[]): { text: string; hit: boolean }[] {
  const find = finder(words);
  const parts: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const m of find ? text.matchAll(find) : []) {
    if (!m[0]) continue;
    if (m.index > at) parts.push({ text: text.slice(at, m.index), hit: false });
    parts.push({ text: m[0], hit: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

/** 截取第一处命中的前后文；原文里对不上时返回 null */
export function excerpt(text: string, words: string[], before = 50, after = 130): string | null {
  const at = finder(words)?.exec(text)?.index;
  if (at === undefined) return null;
  const start = Math.max(0, at - before);
  const end = Math.min(text.length, at + after);
  return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}
