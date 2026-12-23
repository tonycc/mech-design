// 用确定性代码判断每条权利要求引用了谁、属于哪一类。只看编号和原文，不管原文从哪种文件取来

import { type PatentText, textHash } from '@mech-design/shared';

export interface NumberedClaim {
  claim_no: number;
  text: string;
}
export type ParsedClaim = PatentText['claims'][number];

const DELETED = /^[\s(（[]*(?:삭제|削除|删除|刪除|cancell?ed|deleted|gestrichen)[\s)）\].。]*$/iu;

/** 引用句式。先做 NFKC，全角数字和“～”都已归一 */
const WORD = '(?:权利要求|權利要求|請求項|请求项|申請專利範圍|청구항|claims?|(?:Patent)?anspr(?:uch|üche|üchen|uches))';
const RANGE = '(?:to|through|bis|至|到|から|乃至|ないし|내지|[-–~〜])';
const JOIN = `(?:${RANGE}|又は|または|及び|和|及|或|또는|및|or|and|und|oder|/|,|、)`;
const NUMBER = '(?:第|제)?\\s*(\\d+)\\s*(?:項|项|항)?';
const NEXT = `\\s*(?:${JOIN}\\s*)+(?:${WORD}\\s*)?${NUMBER}`;
const LIST = `${NUMBER}(?:${NEXT})*`.replaceAll('(\\d+)', '\\d+');
const REFERENCES = [new RegExp(`${WORD}\\s*${LIST}`, 'giu'), new RegExp(`제\\s*\\d+\\s*항(?:${NEXT.replace('(\\d+)', '\\d+')})*`, 'gu')];
const SPAN = new RegExp(`${NUMBER}\\s*${RANGE}\\s*(?:${WORD}\\s*)?${NUMBER}`, 'giu');

/** 不写编号，指前面的全部权利要求 */
const ALL_PRECEDING = [
  /(?:preceding|previous|foregoing)\s+claims?/iu,
  /vor\p{L}*\s+(?:Patent)?anspr\p{L}+/iu,
  /(?:前述|上述|在先)的?(?:权利要求|權利要求|請求項|请求项)/u,
];
/** 提到了权利要求，但上面的句式都没认出来时用。德文 beansprucht 是“受力”，不算 */
const MENTION = /\bclaim(?:s|ed)?\b|(?<!be)anspr(?:uch|üch|\.)|权利要求|權利要求|請求項|请求项|專利範圍|청구항|제\s*\d+\s*항|(?:한|전|선행하는)\s*항(?:에|의|\s|$)/iu;

/** 原文引用的全部编号；mentioned 表示原文提到了其他权利要求 */
function references(text: string, own: number): { numbers: number[]; mentioned: boolean } {
  const normalized = text.normalize('NFKC');
  const found = new Set<number>();
  for (const pattern of REFERENCES) {
    for (const [phrase] of normalized.matchAll(pattern)) {
      for (const [n] of phrase.matchAll(/\d+/g)) found.add(Number(n));
      for (const [, from, to] of phrase.matchAll(SPAN)) {
        for (let n = Number(from); n <= Number(to) && n - Number(from) < 200; n++) found.add(n);
      }
    }
  }
  if (ALL_PRECEDING.some((p) => p.test(normalized))) for (let n = 1; n < own; n++) found.add(n);
  return { numbers: [...found].sort((a, b) => a - b), mentioned: found.size > 0 || MENTION.test(normalized) };
}

const tail = (text: string, length: number) => [...text].slice(-length).join('');

const AT_END = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** 保护对象的中心词，只用来比较两条权利要求保护的是不是同一种东西 */
function subject(text: string): string {
  const plain = text.replace(/\([^)]*\)/gu, '');
  // 日文和韩文的保护对象写在句末；名称不足 4 个字时，不能带上前面的助词或词尾
  if (AT_END.test(text)) return tail(plain.replace(/[\s。.．]+$/u, ''), 4).replace(/^.*(?:\p{Script=Hiragana}|[는은인한된의할될던]\s)(?=.)/su, '');
  let x = plain.replace(/\s+/gu, ' ').trim();
  if (/^[A-Za-zÄÖÜäöü]/u.test(x)) {
    x = x.replace(/^(?:An?|The|Eine?r?|Der|Die|Das)\s+/u, '');
    const head = x.split(/,|:|;| for | of | in | as | according| comprising| including| wherein| adapted| configured| to | nach | gemäß | zum | zur | für | mit | aufweisend| umfassend| wobei/u)[0]!;
    return head.trim().split(' ').at(-1)!.toLowerCase().replaceAll('-', '');
  }
  if (/^(?:如|根据|依據|根據)/u.test(x)) {
    x = x.replace(/^(?:如|根据|依據|根據)[^，,：:]*?(?:权利要求|權利要求|請求項|请求项|申請專利範圍第)[\p{Nd}\s至或到、中任一項项]*(?:所述)?(?:的|之)?/u, '');
  }
  return tail(x.split(/[，,：:；;]|其中|包括|包含|进一步|進一步|还包|還包/u)[0]!.trim(), 2);
}
function sameSubject(one: string, other: string): boolean {
  const [a, b] = [subject(one), subject(other)];
  if (!a || !b) return false;
  return AT_END.test(one) ? a === b : a.endsWith(b) || b.endsWith(a);
}

/** 写法像另起一个保护对象：“一种……”“A ……”，或德文、英文省略冠词的开头 */
function startsNewSubject(text: string, matches: boolean): boolean {
  if (/^(?:An? |Eine? |一[种種])/u.test(text)) return true;
  if (matches || /^(?:The|Der|Die|Das) /u.test(text)) return false;
  return /^[A-ZÄÖÜ][^,:]*? (?:mit|comprising|including|aufweisend|umfassend)|^[A-ZÄÖÜ][\p{L}\p{N}_-]+, (?:aufweisend|umfassend)/u.test(text);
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
    if (!text.trim()) problems.push(`权利要求 ${claim_no} 没有原文`);
  }
  const numbers = [...texts.keys()].sort((a, b) => a - b);
  const last = numbers.at(-1) ?? 0;
  const gaps = Array.from({ length: last }, (_, i) => i + 1).filter((n) => !texts.has(n));
  if (gaps.length) problems.push(`缺少权利要求 ${gaps.join('、')}`);

  const claims = numbers.map((claim_no): ParsedClaim => {
    const text = texts.get(claim_no)!;
    const claim = (kind: ParsedClaim['kind'], refers_to: number[]) => ({ claim_no, kind, refers_to, text, hash: textHash(text) });
    if (DELETED.test(text)) return claim('deleted', []);
    const { numbers: cited, mentioned } = references(text, claim_no);
    if (!mentioned) return claim('independent', []);
    const valid = cited.filter((n) => n !== claim_no && texts.has(n));
    // 没认出句式，或引用了自己、后面的和不存在的编号，都不能当作独立项
    if (!valid.length || valid.length !== cited.length || valid.some((n) => n > claim_no)) return claim('to_confirm', valid);
    const matches = valid.some((n) => sameSubject(text, texts.get(n)!));
    return claim(startsNewSubject(text, matches) ? 'cross_reference' : matches ? 'dependent' : 'to_confirm', valid);
  });
  return { claims, problems };
}
