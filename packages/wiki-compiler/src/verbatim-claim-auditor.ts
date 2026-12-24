// 核对要件的引文：逐字出自该条权利要求，按顺序拼起来等于全文

import { type PatentText, stripBlank } from '@mech-design/shared';

interface Quoted { id: string; source_clause_quote: string }

/** 两段文字从哪里开始不同，给出全文在该处的一小段 */
function divergence(own: string, joined: string): string {
  let i = 0;
  while (i < own.length && own[i] === joined[i]) i++;
  return i < own.length ? `全文从“${own.slice(i, i + 40)}”起对不上` : '全文之后还有多余的内容';
}

/** 返回一条权利要求的全部问题，没有问题时为空 */
export function auditQuotes(claimNo: number, elements: readonly Quoted[], text: PatentText): string[] {
  const own = stripBlank(text.claims.find((c) => c.claim_no === claimNo)?.text ?? '');
  const others = [...text.claims.filter((c) => c.claim_no !== claimNo).map((c) => c.text), text.description].map(stripBlank);
  const quotes = elements.map((e) => ({ id: e.id, quote: stripBlank(e.source_clause_quote) }));
  const foreign = quotes.filter(({ quote }) => !own.includes(quote)).map(({ id, quote }) => (others.some((t) => t.includes(quote))
    ? `DEPENDENT_CLAIM_POLLUTION 要件 ${id} 的引文不在权利要求 ${claimNo} 内，而在其他权利要求或说明书里`
    : `要件 ${id} 的引文在原文中找不到`));
  if (foreign.length) return foreign;
  const joined = quotes.map((q) => q.quote).join('');
  return joined === own ? [] : [`权利要求 ${claimNo} 的引文按顺序拼接后不等于全文，有遗漏、重复或顺序错误：${divergence(own, joined)}`];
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
