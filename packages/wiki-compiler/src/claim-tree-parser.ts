// 用确定性代码判断每条权利要求引用了谁、属于哪一类。只看编号和原文，不管原文从哪种文件取来

import { type PatentText, textHash } from '@mech-design/shared';

export interface NumberedClaim {
  claim_no: number;
  text: string;
}
export type ParsedClaim = PatentText['claims'][number];

/** 去掉空白后比较，“削　除”也算 */
const DELETED = /^(?:claims?\d*)?[(（[【]*(?:previously)?(?:삭제(?:됨|되었음)?|削除(?:済み?|された)?|[已被]?(?:删除|刪除)|cancell?ed|deleted|gestrichen|entfallen|weggefallen|entfällt|supprimée?|annulée?)[)）\]】.。]*$/iu;
/** 整条只有一句括号说明，没有正文 */
const NOTE_ONLY = /^\s*[(（[【][^)）\]】]*[)）\]】][\s.。]*$/u;

/** 引用句式。先做 NFKC，全角数字和“～”都已归一 */
const WORD = '(?:权利要求|權利要求|請求項|请求项|請求の範囲|(?:申請)?專利(?:申請)?範圍|청구항|claims?|revendications?|(?:Patent)?anspr(?:uch|üche|üchen|uches|uchs))';
const RANGE = '(?:to|through|bis|à|至|到|から|乃至|及至|ないし|내지|부터|[-‐‑–—−~〜])';
const JOIN = `(?:${RANGE}|又は|または|及び|および|若しくは|もしくは|並びに|ならびに|以及|或者|或是|和|及|或|与|與|또는|혹은|및|이나|나|와|과|as well as|or|and|und|oder|bzw\\.?|beziehungsweise|sowie|et|ou|/|&|,|、|・)`;
const NUMBER = '(?:第|제)?\\s*(\\d+)\\s*(?:項|项|항)?';
const NEXT = `\\s*(?:${JOIN}\\s*)+(?:${WORD}\\s*)?${NUMBER}`.replace('(\\d+)', '\\d+');
const LIST = `${NUMBER}(?:${NEXT})*`.replace('(\\d+)', '\\d+');
const REFERENCES = [new RegExp(`${WORD}\\s*${LIST}`, 'giu'), new RegExp(`제\\s*\\d+\\s*항(?:${NEXT})*`, 'gu')];
const SPAN = new RegExp(`${NUMBER}\\s*${RANGE}\\s*(?:${WORD}\\s*)?${NUMBER}`, 'giu');
/** 编号后面隔着没认出的连接词又出现编号，说明没有认全 */
const LEFTOVER = /^(?:\s*(?:\p{L}+\s+){1,3}\d+\s*(?=[,.;:]|$|wherein|wobei|dans)|(?!\D{0,5}(?:ずれか|れか|任|어느))[^\d\s,，、。;；:：()]{1,6}\d+\s*(?:項|项|항)?(?=所|に|の|之|中|记|記|任|에|[,，、。]))/iu;

/** 不写编号，指前面的全部权利要求 */
const ALL_PRECEDING = [
  /(?:preceding|previous|foregoing)\s+claims?/iu,
  /vor\p{L}*\s+(?:Patent)?anspr\p{L}+/iu,
  /revendications?\s+précédentes?/iu,
  /(?:前述|上述|在先)的?(?:权利要求|權利要求|請求項|请求项)(?!第?\d)/u,
];
/** 提到了权利要求，但上面的句式都没认出来时用。德文 beansprucht 是“受力”，不算 */
const MENTION = /\bclaim(?:s|ed)?\b|(?<!be)anspr(?:uch|üch|\.)|revendication|权利要求|權利要求|請求項|请求项|請求の範囲|專利(?:申請)?範圍|청구항|선행\s*항|제\s*\d+\s*항|(?:한|전|선행하는)\s*항(?:에|의|\s|$)/iu;

const CJK = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]';
const CJK_GAP = new RegExp(`(?<=${CJK})\\s+(?=${CJK}|\\d)`, 'gu');
/** 中日文网页常在词中间换行，匹配前去掉字间空白 */
export const normalize = (text: string) => text.normalize('NFKC').replace(CJK_GAP, '');

interface References {
  numbers: number[];
  /** 提到了其他权利要求 */
  mentioned: boolean;
  /** 编号可能没有认全 */
  partial: boolean;
  /** 第一处引用之前的文字 */
  before: string;
}
function references(text: string, own: number): References {
  const found = new Set<number>();
  let partial = false;
  let start = text.length;
  for (const pattern of REFERENCES) {
    for (const match of text.matchAll(pattern)) {
      const [phrase] = match;
      start = Math.min(start, match.index);
      if (LEFTOVER.test(text.slice(match.index + phrase.length))) partial = true;
      for (const [n] of phrase.matchAll(/\d+/g)) found.add(Number(n));
      for (const [, from, to] of phrase.matchAll(SPAN)) {
        for (let n = Number(from); n <= Number(to) && n - Number(from) < 200; n++) found.add(n);
      }
    }
  }
  for (const pattern of ALL_PRECEDING) {
    const match = pattern.exec(text);
    if (!match) continue;
    start = Math.min(start, match.index);
    for (let n = 1; n < own; n++) found.add(n);
  }
  return { numbers: [...found].sort((a, b) => a - b), mentioned: found.size > 0 || MENTION.test(text), partial, before: text.slice(0, start) };
}

const tail = (text: string, length: number) => [...text].slice(-length).join('');

const AT_END = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LATIN = /^[A-Za-zÀ-ÿ]/u;
const LATIN_HEAD_END = /,|:|;| for | of | in | as | that | which | having | with | according| comprising| including| wherein| adapted| configured| to | nach | gemäß | zum | zur | für | mit | einer | eines | des | der | aufweisend| umfassend| wobei| selon | avec | comprenant| comportant| dans /u;

/** 开头写明的保护对象，不含冠词、“一种”和引用语；日文和韩文写在句末，只取最后的名称 */
export function heading(text: string): string {
  const plain = text.replace(/\([^)]*\)/gu, '');
  // 名称不足 4 个字时，不能带上前面的助词或词尾
  if (AT_END.test(text)) return tail(plain.replace(/[\s。.．]+$/u, ''), 4).replace(/^.*(?:\p{Script=Hiragana}|[는은인한된의할될던]\s)(?=.)/su, '');
  let x = plain.replace(/\s+/gu, ' ').trim();
  if (LATIN.test(x)) {
    x = x.replace(/^(?:An?|The|Eine?r?|Der|Die|Das)\s+/u, '');
    return x.split(LATIN_HEAD_END)[0]!.trim().toLowerCase();
  }
  x = x.replace(/^一[种種](?=如|根据|依據|根據)/u, '');
  if (/^(?:如|根据|依據|根據)/u.test(x)) {
    const cited = /^(?:如|根据|依據|根據)[^，,：:]*?(?:权利要求|權利要求|請求項|请求项|專利(?:申請)?範圍第?)/u;
    x = x.replace(new RegExp(`${cited.source}(?:[^，,：:]*?所[述載载](?:的|之)?|(?:[\\p{Nd}\\s至或到、中任一項项第]|請求項|请求项|权利要求|權利要求)*(?:的|之)?)`, 'u'), '');
  }
  return x.split(/[，,：:；;]|其中|包括|包含|进一步|進一步|还包|還包/u)[0]!.trim().replace(/^一[种種]/u, '');
}

/** 两条保护的是不是同一种东西。只比较中心词，西文允许“X 环”与“环”这类复合词 */
export function sameSubject(one: string, other: string): boolean {
  const [a, b] = [heading(one), heading(other)];
  if (!a || !b) return false;
  if (AT_END.test(one)) return a === b;
  // “甲装置的加工装置”是另一种东西
  if (/[的之]./u.test(a) && !b.endsWith(a)) return false;
  // 只有中心词相同还不够：“甲 assembly”和“乙 assembly”是两种东西
  if (LATIN.test(a) && a.includes(' ') && b.includes(' ') && !a.endsWith(` ${b}`) && !b.endsWith(` ${a}`) && a !== b) return false;
  const last = (x: string) => (LATIN.test(x) ? x.split(' ').at(-1)!.replaceAll('-', '') : tail(x, 2));
  return last(a).endsWith(last(b)) || last(b).endsWith(last(a));
}

/** 写成“甲，包含权利要求 1 的乙” */
export const contains = (text: string, before: string) =>
  /\s(?:with|comprising|including|having|mit|aufweisend|umfassend|comprenant|comportant)\s/iu.test(before) ||
  /(?:記載|係る|かかる)の?[^、。,]*を(?:備|有|含|具|用|搭載)/u.test(text) ||
  /(?:기재|따른)[^,.]*[을를]\s*(?:포함|구비|갖|가지)/u.test(text);

/** 写法像另起一个保护对象：“一种……”“A ……”，或德文、英文省略冠词的开头 */
const startsNewSubject = (text: string) =>
  /^(?:An? |Eine? |一[种種])/u.test(text) ||
  (!/^(?:The|Der|Die|Das) /u.test(text) &&
    /^[A-ZÄÖÜ][^,:]*? (?:mit|comprising|including|aufweisend|umfassend)|^[A-ZÄÖÜ][\p{L}\p{N}_-]+, (?:aufweisend|umfassend)/u.test(text));

function relation(text: string, before: string, cited: readonly string[]): 'dependent' | 'cross_reference' | 'to_confirm' {
  const identical = cited.some((c) => heading(c) === heading(text));
  if (contains(normalize(text), before)) {
    if (!identical || AT_END.test(text)) return startsNewSubject(text) ? 'cross_reference' : 'to_confirm';
  } else if (identical && /^(?:An? |Eine? |一[种種](?:如|根据|依據|根據))/u.test(text)) return 'dependent';
  const matches = cited.some((c) => sameSubject(text, c));
  if (/^(?:An? |Eine? |一[种種])/u.test(text) || (!matches && startsNewSubject(text))) return 'cross_reference';
  return matches ? 'dependent' : 'to_confirm';
}

/**
 * 判断全部权利要求的类型和所引编号。
 * problems 不为空表示编号不完整，不能当作解析成功
 */
export function parseClaimTree(input: readonly NumberedClaim[]): { claims: ParsedClaim[]; problems: string[] } {
  const problems: string[] = [];
  const texts = new Map<number, string>();
  for (const { claim_no, text } of input) {
    if (texts.has(claim_no)) problems.push(`权利要求 ${claim_no} 重复`);
    else texts.set(claim_no, text);
    if (!Number.isInteger(claim_no) || claim_no < 1) problems.push(`权利要求编号 ${claim_no} 无效`);
    if (!text.trim()) problems.push(`权利要求 ${claim_no} 没有原文`);
  }
  const numbers = [...texts.keys()].sort((a, b) => a - b);
  const last = numbers.at(-1) ?? 0;
  const gaps = Array.from({ length: last }, (_, i) => i + 1).filter((n) => !texts.has(n));
  if (gaps.length) problems.push(`缺少权利要求 ${gaps.join('、')}`);

  const claims = numbers.map((claim_no): ParsedClaim => {
    const text = texts.get(claim_no)!;
    const claim = (kind: ParsedClaim['kind'], refers_to: number[]) => ({ claim_no, kind, refers_to, text, hash: textHash(text) });
    if (DELETED.test(text.replace(/\s+/gu, ''))) return claim('deleted', []);
    const { numbers: cited, mentioned, partial, before } = references(normalize(text), claim_no);
    if (!mentioned) return claim(NOTE_ONLY.test(text) ? 'to_confirm' : 'independent', []);
    const valid = cited.filter((n) => n !== claim_no && texts.has(n));
    // 没认出句式、编号没认全，或引用了自己、后面的和不存在的编号，都要转人工
    if (partial || !valid.length || valid.length !== cited.length || valid.some((n) => n > claim_no)) return claim('to_confirm', valid);
    return claim(relation(text, before, valid.map((n) => texts.get(n)!)), valid);
  });
  return { claims, problems };
}
