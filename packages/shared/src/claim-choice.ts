/**
 * 引文里的择一写法（甲或乙）。拆解没有记下几条用语是并列还是择一，只看原文：写了这些的，没有其中一种仍可能符合，不能得出缺少。
 * “一个或多个”“至少一个轴承”也会算进来，宁可不下结论；one of the leaves 这样指其中一个的不算。只认专利常见的中、英、日、韩、德、法文
 */
const CHOICE = new RegExp([
  String.raw`(?<!\p{L})(?:or|(?:any|at least|either) one of|one of(?! (?:the|said) (?!group|following)(?:(?!and |or )\p{L}+ ){0,2}\p{L}+s(?!\p{L}|,? (?:and|or) ))|any of|either of|selected from|chosen from|alternatively|oder|entweder|(?:mindestens|wenigstens|zumindest) eine?[mnrs]?|ausgewählt|ou|au moins une?|choisie?s?)(?!\p{L})`,
  '或|任[一何意]|择一|擇一|之一|其中一|至少一(?!部)|至少1|选自|選自',
  'または|又は|若しくは|もしくは|或いは|あるいは|いずれか|何れか|何れ|少なくとも(?:一つ|1つ|ひとつ|一方|1個|一個|一種|1種)|選択され|選ばれ',
  '또는|혹은|거나|적어도 ?(?:하나|한 ?개|일)|어느 ?하나|중 ?하나|선택되|선택된',
].join('|'), 'iu');
const OR = String.raw`(?:(?:or|oder|ou)(?!\p{L})|或|または|又は|若しくは|もしくは|또는|혹은)`;
const AND = String.raw`(?:(?:and|or|und|oder|et|ou)(?!\p{L})|以?及|和|或|および|及び|並びに|または|又は|및|또는)`;
const STARTS_WITH_OR = new RegExp(String.raw`^[\s\p{P}]*${OR}`, 'iu');
const ENDS_WITH_OR = new RegExp(String.raw`(?:(?<!\p{L})(?:or|either|oder|entweder|ou|soit)|或者?|または|又は|若しくは|もしくは|또는|혹은)[\s\p{P}]*$`, 'iu');
const STARTS_WITH_AND = new RegExp(String.raw`^[\s\p{P}]*${AND}`, 'iu');
const ENDS_WITH_AND = new RegExp(String.raw`(?:(?<!\p{L})(?:and|or|und|oder|et|ou)|以?及|和|或者?|および|及び|並びに|または|又は|및|또는)[\s\p{P}]*$`, 'iu');
const ENDS_WITH_COMMA = /[,，、]\s*$/;
/** 要选的几种写在后面：at least one of:、选自以下： */
const OPENS_LIST = /(?:[:：]|(?<!\p{L})(?:of|from|aus|parmi|entre))\s*$/iu;
/** 冒号前是总起，不是要选的清单：A method or device comprising: */
const OPENS_BODY = /(?:compris\p{L}*|includ\p{L}*|having|umfass\p{L}*|aufweis\p{L}*|comprenant|包括|包含|具有|具备|具備|特征在于|特徵在於|備え\p{L}*|有する|포함\p{L}*)[\s\p{P}]*$/iu;

const flat = (quote: string) => quote.normalize('NFKC').replace(/\s+/g, ' ');
export const hasChoice = (quote: string) => CHOICE.test(flat(quote));

interface Quoted { source_clause_quote: string }
/** 同一条权利要求只算一次：一个部位要拿每种结构对照几百件专利 */
const found = new WeakMap<readonly Quoted[], ReadonlySet<Quoted>>();
/** 一条权利要求里属于择一写法的要件。几种可能被拆成相邻几个要件的也算；分不清从哪里开始、到哪里为止时，多算不少算 */
export function choicesIn<T extends Quoted>(elements: readonly T[]): ReadonlySet<T> {
  const known = found.get(elements);
  if (known) return known as ReadonlySet<T>;
  const quotes = elements.map((e) => flat(e.source_clause_quote));
  const marked = new Set<number>();
  quotes.forEach((quote, i) => {
    if (CHOICE.test(quote)) marked.add(i);
    // 甲、｜乙、｜或丙
    if (STARTS_WITH_OR.test(quote)) {
      let k = i - 1;
      if (k >= 0) marked.add(k);
      while (--k >= 0 && ENDS_WITH_COMMA.test(quotes[k]!)) marked.add(k);
    }
    // 甲或｜乙
    if (ENDS_WITH_OR.test(quote) && i + 1 < quotes.length) marked.add(i + 1);
    // 至少一个：｜甲；｜乙；｜和丙
    if (OPENS_LIST.test(quote) && !OPENS_BODY.test(quote) && CHOICE.test(quote.slice(-60))) {
      for (let k = i + 1; k < quotes.length; k++) {
        marked.add(k);
        if (STARTS_WITH_AND.test(quotes[k]!) || (k > i + 1 && ENDS_WITH_AND.test(quotes[k - 1]!))) break;
      }
    }
  });
  const result = new Set([...marked].map((i) => elements[i]!));
  found.set(elements, result);
  return result;
}
