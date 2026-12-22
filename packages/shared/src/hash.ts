import { createHash } from 'node:crypto';

// 比对原文时忽略全部空白。U+0085 不在 JS 的 \s 内，U+200B 是网页里常见的零宽空格，单独列出
const BLANK = /[\s\u0085\u200B]+/gu;

export const stripBlank = (text: string): string => text.replace(BLANK, '');

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);

/** 权利要求原文的校验值 */
export const textHash = (text: string): string => sha(stripBlank(text));

export interface HashedElement {
  id: string;
  source_clause_quote: string;
  feature: string;
}

/** 结论所绑定的校验值：原文或要件一改就变；标准用语的增减不影响 */
export const claimContentHash = (text: string, elements: readonly HashedElement[] | null): string =>
  sha(JSON.stringify([stripBlank(text), (elements ?? []).map((e) => [e.id, stripBlank(e.source_clause_quote), e.feature.trim()])]));

/** 设计知识等整条记录的校验值。契约解析后字段顺序固定，与文件里的书写顺序无关 */
export const recordHash = (record: object): string => sha(JSON.stringify(record));
