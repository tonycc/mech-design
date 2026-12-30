// 引文里的择一写法（甲或乙）。拆解没有记下几条用语是并列还是择一，只能看原文：写了这些的，没有其中一种仍可能符合，不能得出缺少。
// 分不清的按择一算，宁可请人看原文。只认专利常见的中、英、日、韩、德、法文

/** 前后不能紧接字母的词 */
const word = (list: string) => String.raw`(?<!\p{L})(?:${list})(?!\p{L})`;
const any = (...parts: string[]) => new RegExp(parts.join('|'), 'iu');

/** 只说数量，不是择一：完全没有的仍是缺少。one or more of 这样后面列出几种的除外 */
const QUANTITY = new RegExp([
  word(String.raw`(?:one|two|\d+) or (?:more|two|several)(?! of)|eine?[mnrs]? oder mehrere[nrs]?|une? ou plusieurs`),
  '[一二两1-9][个個种種根条片件]?(?:或|或者)(?:多|数|數|几|幾|两|兩|二|更多|以上)[个個种種根条片件]?',
  '(?:一|1|ひと)つ?(?:または|又は|若しくは|もしくは|或いは|あるいは)(?:複数|二以上|2以上|それ以上)', '(?:하나|한 ?개|1개) ?(?:또는|혹은) ?(?:그 ?이상|복수|다수|여러)',
].join('|'), 'giu');

const OR = String.raw`(?:(?:(?:and|und|et) ?/ ?)?(?:or|oder|ou)(?!\p{L})|soit(?!\p{L})|(?:[和及与與] ?/ ?)?或者?|(?:(?:及び|および) ?/ ?)?(?:または|又は|若しくは|もしくは|或いは|あるいは)|(?:및 ?/ ?)?(?:또는|혹은))`;
const AND = String.raw`(?:(?:and|und|et)(?!\p{L})|以?及|和|与|與|および|及び|並びに|및)`;
/** “与之一起转动”“与之一一对应”里的“之一”不是择一 */
const CHOICE = any(
  word('or|(?:any|either) (?:one )?of|at least one of|chosen from|selected from|alternatively|oder|entweder|(?:mindestens|wenigstens|zumindest) eine?[mnrs]? (?:von|aus|der|des)|ausgewählt|ou|soit|au moins une? (?:de|des|du|parmi)|choisie?s?'),
  String.raw`(?<!\p{L})one of(?! (?:the|said) (?!group|following)(?:(?!and |or )\p{L}+ ){0,2}\p{L}+s(?!\p{L}|,? (?:and|or) ))(?!\p{L})`,
  '或|任[一何意]|择一|擇一|(?<![与與和同跟随隨])之一|之一(?![起同体體并併致一])|其中一|中的?至少[一1](?!部)|至少[一1][种種者项項]|选自|選自',
  'または|又は|若しくは|もしくは|或いは|あるいは|いずれか|何れか|何れ|(?:の|うち|から)、?少なくとも(?:一(?!部)|1|ひと)|選択され|選ばれ',
  '또는|혹은|거나|중(?:에서)? ?(?:적어도|어느|하나)|어느 ?하나|선택되|선택된',
);
const STARTS_WITH_OR = any(String.raw`^[\s\p{P}]*${OR}`);
const ENDS_WITH_OR = any(String.raw`(?:(?<!\p{L})(?:or|either|oder|entweder|ou|soit)|或者?|または|又は|若しくは|もしくは|或いは|あるいは|또는|혹은|거나)[\s\p{P}]*$`);
const STARTS_WITH_LINK = any(String.raw`^[\s\p{P}]*(?:${AND}|${OR})`);
const ENDS_WITH_LINK = any(String.raw`(?:(?<!\p{L})(?:and|und|et|or|oder|ou)|以?及|和|或者?|および|及び|または|又は|및|또는)[\s\p{P}]*$`);
const HAS_AND = any(word('and|und|et'), '以?及|和|与|與|と(?!、?$)|および|及び|및|[과와](?= )');

/** 几种可能写在前、择一写在最后：螺钉、铆钉中的至少一种 */
const CLOSER = any(String.raw`^(.*?)(?:中的?(?:至少|任|其中|某)?[一意何1](?!部).*|(?:の|の?うちの?|から)、?(?:いずれか|何れか|少なくとも(?!一部)|選択|選ば).*|(?: ?중(?:에서)? ?(?:적어도|어느|하나|선택)).*)$`);
/** 几种可能写在后面的技术特征里：at least one of:、选自 */
const OPENER = any(
  word(String.raw`(?:any|either|one|at least one|one or more) (?:one )?of|(?:selected|chosen) from`) + String.raw`(?: (?:the|a|following|group|consisting of|comprising))*[\s:：]*$`,
  word('ausgewählt aus|(?:mindestens|wenigstens|zumindest) eine?[mnrs]? (?:von|aus|der|des)|choisie?s? parmi|au moins une? (?:de|des|du|parmi)') + String.raw`(?: \p{L}+){0,3}[\s:：]*$`,
  '(?:选自|選自)(?:由|于|於|以下|下列|下述|各项|各項|的|组|組)*[:：]?$',
  '(?:以下|下列|下述)[^:：]{0,8}(?:之一|任[一意何]|至少[一1])[^:：]{0,4}[:：]?$', '(?:之一|任一|至少一|择一|擇一)[种種者项項个個]?[:：]$',
  '(?:いずれか|少なくとも(?:一|1|ひと)つ?)[^:：]{0,6}[:：]$', '(?:하나|한 ?개)[^:：]{0,6}[:：]$',
);

/** 带谓语或介词的不只是清单里的一项，前面的技术特征与它不并列 */
const LEAD = any(
  word(String.raw`having|has|have|by|with|wherein|whereby|which|that|is|are|being|compris\p{L}*|includ\p{L}*|\p{L}+ing (?:the|a|an|said|one|two)|mit|durch|wobei|ist|sind|aufweis\p{L}*|par|avec|ayant|est|sont`),
  '具有|设有|設有|包括|包含|通过|通過|用|由|为|為|所述|前述|其|选自|選自|是', '[でがはを]|前記', '[은는을를]|으?로|상기', '[:：]',
);
const isItem = (quote: string) => !LEAD.test(quote) && (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(quote) ? quote.replace(/\s/g, '').length <= 14 : quote.split(' ').filter((w) => /\p{L}/u.test(w)).length <= 5);
/** 清单用什么隔开；不是隔开的为空 */
const separator = (quote: string) => {
  const mark = new RegExp(String.raw`([,，、;；])\s*(?:${AND}|${OR})?\s*$`, 'iu').exec(quote)?.[1];
  return mark && (/[;；]/.test(mark) ? ';' : ',');
};
/** 日文“ねじと、”、韩文“나사와,”是并列部件的写法 */
const JOINED = /(?:と|[과와])\s*[,、;]\s*$/u;

const flat = (quote: string) => quote.normalize('NFKC').replace(/\s+/g, ' ').trim();
/** 去掉只说数量的写法再看 */
const chooses = (quote: string) => CHOICE.test(quote.replace(QUANTITY, ' '));

/** 不看冒号时，这样开头的是在说一组零件中的一个，不是清单的第一项 */
const NOT_LISTED = any(String.raw`^\s*(?:(?:the|said|its|their)(?!\p{L})|(?:a|an) (?:pair|plurality|set|group|number)(?!\p{L})|所述|前述|上述|该|該|前記|상기)`);
/** “at least one of: a screw;”这样把清单的开头和前几项写在一起、后面还有几项的，按写成几段看：切得粗细不同，结论要一样。清单已经写完的不分 */
function unfold(quote: string): string[] {
  if (OPENER.test(quote) || !separator(quote) || !CHOICE.test(quote)) return [quote];
  for (let at = quote.length - 1; at > 0; at--) {
    const [head, rest] = [quote.slice(0, at), quote.slice(at)];
    if (!/\p{L}/u.test(rest) || (/^\p{L}/u.test(rest) && /[a-z]$/iu.test(head)) || !OPENER.test(head)) continue;
    // 开头语会把后面的冠词一并算进去
    const listed = `${/(?:the|an?)\s*$/iu.exec(head)?.[0] ?? ''}${rest}`;
    const items = rest.split(/(?<=[,，、;；])/u).filter((x) => x.trim());
    if (HAS_AND.test(rest) || chooses(rest) || !items.every(isItem) || (!/[:：]\s*$/.test(head) && NOT_LISTED.test(listed))) return [quote];
    return [head, ...items];
  }
  return [quote];
}

interface Quoted { source_clause_quote: string }
function mark(quotes: string[]): Set<number> {
  const marked = new Set<number>();
  /** 从第 i 个往回，把同一份清单里的都算上：它只是一项时，前一个也用同样的符号隔开的才并列 */
  const back = (i: number, first: string | undefined, joined: boolean) => {
    let sep = first;
    for (let k = i - 1; k >= 0; k--) {
      const own = separator(quotes[k]!);
      if (!own || (sep && own !== sep) || (!joined && JOINED.test(quotes[k]!))) return;
      sep = own;
      marked.add(k);
      if (!isItem(quotes[k]!)) return;
    }
  };
  quotes.forEach((quote, i) => {
    if (OPENER.test(quote)) {
      marked.add(i);
      for (let k = i + 1; k < quotes.length; k++) {
        const own = quotes[k]!;
        marked.add(k);
        if (STARTS_WITH_LINK.test(own) || (k > i + 1 && ENDS_WITH_LINK.test(quotes[k - 1]!)) || /[.。]$/.test(own)) break;
        // 几种都写在这一个里了，或逗号隔开的清单到分号为止
        if (separator(own) === ';' && ((HAS_AND.test(own) && !ENDS_WITH_LINK.test(own)) || (k > i + 1 && separator(quotes[k - 1]!) === ','))) break;
      }
      return;
    }
    if (!chooses(quote) && !STARTS_WITH_OR.test(quote) && !ENDS_WITH_OR.test(quote)) return;
    marked.add(i);
    if (ENDS_WITH_OR.test(quote) && i + 1 < quotes.length) marked.add(i + 1);
    if (STARTS_WITH_OR.test(quote)) {
      if (!i) return;
      // 紧挨着的一定是另一种
      marked.add(i - 1);
      if (isItem(quotes[i - 1]!)) back(i - 1, separator(quotes[i - 1]!), false);
      return;
    }
    const before = CLOSER.exec(quote)?.[1];
    if (before !== undefined) {
      if (isItem(before) && !HAS_AND.test(before)) back(i, undefined, true);
    } else if (isItem(quote)) back(i, ',', false);
  });
  return marked;
}

/** 同一条权利要求只算一次：一个部位要拿每种结构对照几百件专利 */
const known = new WeakMap<readonly Quoted[], ReadonlySet<Quoted>>();
/** 一条权利要求里属于择一写法的技术特征；几种可能被拆成相邻几个技术特征的都算 */
export function choicesIn<T extends Quoted>(elements: readonly T[]): ReadonlySet<T> {
  const done = known.get(elements);
  if (done) return done as ReadonlySet<T>;
  const parts = elements.flatMap((e) => unfold(flat(e.source_clause_quote)).map((quote) => ({ e, quote })));
  const result = new Set([...mark(parts.map((p) => p.quote))].map((i) => parts[i]!.e));
  known.set(elements, result);
  return result;
}
