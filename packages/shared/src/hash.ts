import { createHash } from 'node:crypto';
import type { ClaimElement } from './patent.ts';

// 比对原文时忽略全部空白。U+0085 不在 JS 的 \s 内，U+200B 是网页里常见的零宽空格，单独列出
const BLANK = /[\s\u0085\u200B]+/gu;

export const stripBlank = (text: string): string => text.replace(BLANK, '');

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);

/** 权利要求原文的校验值 */
export const textHash = (text: string): string => sha(stripBlank(text));

/** 结论所绑定的校验值：原文或技术特征的任何字段一改就变；标准用语除外，它的变更另行处理 */
export const claimContentHash = (text: string, elements: readonly ClaimElement[] | null): string =>
  sha(
    JSON.stringify([
      stripBlank(text),
      (elements ?? []).map(({ structure_terms: _, term_doubts: __, source_clause_quote, ...rest }) => ({ ...rest, quote: stripBlank(source_clause_quote) })),
    ]),
  );

/** 设计知识等整条记录的校验值。契约解析后字段顺序固定，与文件里的书写顺序无关 */
export const recordHash = (record: object): string => sha(JSON.stringify(record));
