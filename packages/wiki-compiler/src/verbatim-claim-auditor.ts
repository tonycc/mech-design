// 核对技术特征的引文：逐字出自该条权利要求，按顺序拼起来等于全文

import { type PatentText, stripBlank } from '@mech-design/shared';

interface Quoted { id: string; source_clause_quote: string }

/** 两段文字从哪里开始不同，给出原文在该处的一小段；都已去掉空白 */
export function divergence(own: string, joined: string, name = '全文'): string {
  let i = 0;
  while (i < own.length && own[i] === joined[i]) i++;
  return i < own.length ? `${name}从“${own.slice(i, i + 40)}”起对不上` : `${name}之后还有多余的内容`;
}

/** 返回一条权利要求的全部问题，没有问题时为空 */
export function auditQuotes(claimNo: number, elements: readonly Quoted[], text: PatentText): string[] {
  const own = stripBlank(text.claims.find((c) => c.claim_no === claimNo)?.text ?? '');
  const others = [...text.claims.filter((c) => c.claim_no !== claimNo).map((c) => c.text), text.description].map(stripBlank);
  const quotes = elements.map((e) => ({ id: e.id, quote: stripBlank(e.source_clause_quote) }));
  const foreign = quotes.filter(({ quote }) => !own.includes(quote)).map(({ id, quote }) => (others.some((t) => t.includes(quote))
    ? `DEPENDENT_CLAIM_POLLUTION 技术特征 ${id} 的引文不在权利要求 ${claimNo} 内，而在其他权利要求或说明书里`
    : `技术特征 ${id} 的引文在原文中找不到`));
  if (foreign.length) return foreign;
  const joined = quotes.map((q) => q.quote).join('');
  return joined === own ? [] : [`权利要求 ${claimNo} 的引文按顺序拼接后不等于全文，有遗漏、重复或顺序错误：${divergence(own, joined)}`];
}

/** 说明有没有引文出自该条以外，没有时为 undefined */
export function foreignQuote(claimNo: number, quotes: readonly string[], text: PatentText): string | undefined {
  const own = stripBlank(text.claims.find((c) => c.claim_no === claimNo)?.text ?? '');
  const others = [...text.claims.filter((c) => c.claim_no !== claimNo).map((c) => c.text), text.description].map(stripBlank);
  const found = quotes.map(stripBlank).find((q) => !own.includes(q) && others.some((t) => t.includes(q)));
  return found && `DEPENDENT_CLAIM_POLLUTION 引文“${found.length > 40 ? `${found.slice(0, 40)}…` : found}”不在权利要求 ${claimNo} 内，而在其他权利要求或说明书里`;
}

/** 引文与原文对不上的一段：从 from 到 to（不含）的技术特征，应当合起来等于 text（不计空白） */
export interface Mismatch { from: number; to: number; text: string; problem: string }

/**
 * 找出一条权利要求里引文对不上的那一段，没有问题时为 undefined。从头、从尾各自逐个对上，剩下的就是。
 * 不能只看引文在不在该条里：抄了另一条相近的话、少一两个字的，往往仍是该条的一部分，只有按位置才看得出
 */
export function locateMismatch(claimNo: number, quotes: readonly string[], text: PatentText): Mismatch | undefined {
  const own = stripBlank(text.claims.find((c) => c.claim_no === claimNo)?.text ?? '');
  const given = quotes.map(stripBlank);
  let [from, start] = [0, 0];
  while (from < given.length && own.startsWith(given[from]!, start)) start += given[from++]!.length;
  if (from === given.length && start === own.length) return undefined;
  let [to, end] = [given.length, own.length];
  while (to > from && end - given[to - 1]!.length >= start && own.endsWith(given[to - 1]!, end)) end -= given[--to]!.length;
  const wrong = given.slice(from, to);
  // 漏了几个字的，分不清属于前一个还是后一个技术特征，两个一起改；只是多出几个技术特征的，连同相邻的一个改。
  // 分界不在标点后面的，相邻的技术特征可能少抄了字，漏掉的字落在这一段里，也一起改
  const midway = (at: number) => at > 0 && at < own.length && (!/[,;:.，；：。、]/.test(own[at - 1]!) || /\d/.test(own[at]!));
  const gap = from === to;
  const [before, after] = [gap || start === end || midway(start), gap || midway(end)];
  if (before && from > 0) start -= given[--from]!.length;
  if ((after || start === end) && to < given.length) end += given[to++]!.length;
  const problem = foreignQuote(claimNo, wrong, text) ?? `引文与权利要求 ${claimNo} 的原文对不上，有改写、遗漏、重复或顺序错误`;
  return { from, to, text: own.slice(start, end), problem };
}

/** 核对通过后，把引文换成原文里对应的一段，空白以原文为准 */
export function sliceOriginal(claim: string, quotes: readonly string[]): string[] {
  const blank = (at: number) => stripBlank(claim[at]!) === '';
  let at = 0;
  return quotes.map((quote) => {
    while (at < claim.length && blank(at)) at++;
    const start = at;
    for (let left = stripBlank(quote).length; left > 0; at++) if (!blank(at)) left--;
    return claim.slice(start, at);
  });
}
