// 设计知识所引的专利原文和技术特征有没有变。依据的是所引内容的校验值，与核对用的校验值分开

import { type KnowledgeRecord, stripBlank, textHash, withConfirmedKinds } from '@mech-design/shared';
import { compareAgain } from './claim-differences.ts';
import type { Library, PatentFile } from './library.ts';

/** “编号#权利要求号”或“编号#description”现在的原文；没有时为 undefined */
export function sourceText(library: Library, source: string): string | undefined {
  const [id = '', anchor] = source.split('#');
  let docs = patents.get(library);
  if (!docs) patents.set(library, docs = new Map(library.families.flatMap((f) => f.patents).map((p) => [p.record.doc_id, p])));
  const patent = docs.get(id);
  if (!patent) return undefined;
  if (anchor === 'description') return patent.text.description || undefined;
  return withConfirmedKinds(patent.record, patent.text).claims.find((c) => String(c.claim_no) === anchor && c.kind !== 'deleted')?.text;
}

const patents = new WeakMap<Library, Map<string, PatentFile>>();

export interface SourceState {
  /** 与提炼时依据的是同一版 */
  same: boolean;
  /** 要重新提炼：引文在现在的原文里对不上，或各国的比对结果变了。原文别处有改动、所引的部分没有变的不算 */
  changed: boolean;
  /** 在现在的原文里找不到的引文 */
  lost: string[];
}
/** 没有写 source_basis 的（人工录入、文档拆出的）不由程序跟踪，返回 undefined */
export function sourceState(library: Library, { source_basis: basis, source_quotes: quotes = [] }: Pick<KnowledgeRecord, 'source_basis' | 'source_quotes'>): SourceState | undefined {
  if (!basis) return undefined;
  const lost = quotes.filter((q) => !stripBlank(sourceText(library, q.source) ?? '').includes(stripBlank(q.text))).map((q) => q.text);
  const texts = Object.entries(basis.texts ?? {});
  const moved = basis.comparison ? compareAgain(library, basis.comparison)?.hash !== basis.comparison.hash : false;
  const same = !moved && texts.every(([source, hash]) => textHash(sourceText(library, source) ?? '') === hash);
  return { same, changed: moved || (!same && (lost.length > 0 || texts.some(([source]) => sourceText(library, source) === undefined))), lost };
}
