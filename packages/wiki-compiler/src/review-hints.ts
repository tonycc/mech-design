// 待处理的内容，程序先替人想好的：权利要求多半是哪一类，单条结论要人做哪一件事、写法改成什么样。只作建议，由人确认后才写入

import type { ReviewList } from '@mech-design/server';
import { type ConclusionDraft, type ConfirmedKind, type ReviewHints, taskOf } from '@mech-design/shared';
import { contains, normalize, sameSubject } from './claim-tree-parser.ts';
import { isListed, measures } from './ingest/measures.ts';

const DELETED = /^[\s(（[【]*(?:claims?\s*\d*\s*)?(?:was |is |has been |currently |previously )?(?:cancel|delet|withdrawn|删除|刪除|削除|삭제|gestrichen|entfallen|supprim)/iu;
/** “The 甲 of claim 1”“The 甲 recited in claim 1” */
const THE_SAME = /^The\s+(.+?)\s*,?\s+(?:(?:as\s+)?(?:recited|claimed|defined|described|set\s+forth)\s+)?(?:of|in|according\s+to|as\s+in)\s+(?:any\s+(?:one\s+)?of\s+)?(?:the\s+)?claims?\s*\d/iu;
/** 中日韩文里另起的一种东西：“具备权利要求 1 所述乙的甲”“請求項１に記載の乙と、を備えた甲” */
const MADE_WITH = [
  /^一[种種][^，,：:]{1,40}[，,：:].*?(?:具备|具備|具有|包括|包含|設有|设有)[^，。]*?(?:权利要求|權利要求|請求項|请求项)\s*\p{Nd}/su,
  /請求項[^、。]*(?:記載|係る|かかる)の?[^、。]*?と?、?\s*を\s*(?:備|有|具)[^、。]*[^、。\s]。?$/u,
  /항[^,.]*(?:기재|따른)[^,.]*[을를]\s*(?:포함|구비|갖|가지)[^,.]*\.?$/u,
];

/** 没有把握的返回 undefined，由人选 */
export function suggestKind(text: string, cited: readonly string[]): ConfirmedKind | undefined {
  if (!cited.length) return DELETED.test(text) && [...text].length < 60 ? 'deleted' : undefined;
  const plain = normalize(text).replace(/\s+/gu, ' ').trim();
  const name = THE_SAME.exec(plain)?.[1]?.toLowerCase();
  if (name) {
    // 引用以前就写明带着别的东西的，可能是另一种产品
    if (contains(plain, ` ${name} `)) return undefined;
    return cited.every((c) => { const other = c.replace(/^\s*(?:An?|The)\s+/iu, '').toLowerCase(); return other.startsWith(name) && !/^[\p{L}\p{N}-]/u.test(other.slice(name.length)); }) ? 'dependent' : undefined;
  }
  if (!/^[A-Za-zÀ-ÿ]/u.test(plain) && MADE_WITH.some((x) => x.test(plain)) && !cited.some((c) => sameSubject(text, c))) return 'cross_reference';
  return undefined;
}

/** 能写成小数的分数；除不尽的返回 undefined */
const decimal = (whole: number, a: number, b: number) => { const x = b ? whole + a / b : NaN; return Number(x.toFixed(6)) === x ? String(x) : undefined; };
type Change = [from: string, to: string];
/** 把分数写成小数。改不了的原样留着 */
function withoutFractions(text: string, changes: Change[]): string {
  let next = text;
  // 从后往前改，前面的位置不变
  for (const m of measures(text, { own: true }).filter((x) => x.unclear === '是分数').reverse()) {
    const found = /(\d+)\s*[/⁄]\s*(\d+)/u.exec(m.text);
    if (!found || !text.startsWith(found[0], m.at + found.index)) continue;
    // “1 1/2”是一又二分之一；前面连着别的数字或连字符的分不清，不改
    const before = text.slice(0, m.at + found.index);
    const whole = /(?<![\d.,/⁄])(\d+)\s+$/u.exec(before);
    if (!whole && /[\d.,/⁄]\s*[-－–]?\s*$/u.test(before)) continue;
    const to = decimal(Number(whole?.[1] ?? 0), Number(found[1]), Number(found[2]));
    if (!to) continue;
    const [from, end] = [whole ? whole.index : before.length, before.length + found[0].length];
    next = next.slice(0, from) + to + next.slice(end);
    changes.unshift([text.slice(from, end), to]);
  }
  return next;
}
/** 换成允许的单位表里的写法；表里没有的返回 undefined */
export function listedUnit(token: string): string | undefined {
  const [found, ...more] = measures(`1 ${token}`, { own: true });
  return found && !more.length && !found.unclear && isListed(found.unit) ? found.unit : undefined;
}

/** 分数写成小数，原因里点到的单位换成通用写法。done 表示已经没有不能用的写法 */
export function tidy(reason: string, { statement, conditions = '', required_measure: measure = '', unit }: ConclusionDraft['record']) {
  const changes: Change[] = [];
  const named = [...reason.matchAll(/单位 ([^；]*?) 不在允许的单位表内/g)].flatMap((m) => m[1]!.split('、'));
  const units = [...new Set(named)].map((from) => ({ from, to: listedUnit(from) }));
  const clean = (text: string) => units.reduce((t, { from, to }) => {
    if (!to || to === from || !t.includes(from)) return t;
    changes.push([from, to]);
    return t.replaceAll(from, to);
  }, withoutFractions(text, changes));
  const next = { statement: clean(statement), conditions: clean(conditions), ...(measure ? { requiredMeasure: clean(measure) } : {}) };
  const own = unit && (unit === '1' || isListed(unit) ? unit : listedUnit(unit));
  if (unit && own && own !== unit) changes.push([unit, own]);
  const left = measures(`${next.statement}\n${next.conditions}\n${next.requiredMeasure ?? ''}`, { own: true });
  return {
    ...next, ...(own ? { unit: own } : {}),
    changes: changes.filter(([from, to], i) => changes.findIndex((c) => c[0] === from && c[1] === to) === i),
    // 只看原因里点到的；公式 0.5 at^2 里的 at 不是单位
    done: !left.some((m) => m.unclear) && !(unit && !own) && units.every((u) => u.to),
  };
}

export function hintsFor({ kinds, conclusions }: Pick<ReviewList, 'kinds' | 'conclusions'>): ReviewHints {
  return {
    kinds: Object.fromEntries(kinds.map((k) => [k.docId, Object.fromEntries(k.claims.flatMap((c) => { const kind = suggestKind(c.text, c.cited.map((x) => x.text)); return kind ? [[c.claimNo, kind]] : []; }))])),
    conclusions: Object.fromEntries(conclusions.map(({ id, reason, draft, twin }) => {
      const { done, ...tidied } = tidy(reason, draft.record);
      const task = taskOf(reason, { related: Boolean(draft.replaces || draft.base), versions: Boolean(draft.versions?.others.some((v) => v.result === 'different' && v.quotes)), twin: Boolean(twin), tidied: done });
      return [id, { task, ...tidied }];
    })),
  };
}
