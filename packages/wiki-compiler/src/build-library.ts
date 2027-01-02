// 把一条条记录整理成 Library，和在内存里试做一批改动

import { UserError } from '@mech-design/server';
import { describeError, FamilyRecord, KnowledgeRecord, PatentRecord, PatentText, ReferenceRecord, Vocabulary } from '@mech-design/shared';
import type { z } from 'zod';
import { checkLibrary } from './check.ts';
import { emptyLibrary, type Family, type Issue, type Library } from './library.ts';
import { type Changes, recordKey, plain, type StoredRecord } from './records.ts';

/** 导出时写在哪个文件；报错时用它指明是哪一条 */
export function fileOf({ kind, id, content }: StoredRecord): string {
  const family = `records/patents/${(content as Partial<PatentRecord>).family_id}`;
  switch (kind) {
    case 'vocabulary': return 'vocabulary.yaml';
    case 'family': return family;
    case 'patent': return `${family}/${id}.yaml`;
    // 原文与专利同在一个目录，目录要看专利记录，见 exportFiles
    case 'text': return `${id}.text.json`;
    case 'knowledge': return `records/knowledge/${(content as KnowledgeRecord).kind}.yaml`;
    case 'reference': return 'records/knowledge/references.yaml';
  }
}

const SCHEMA: Record<StoredRecord['kind'], z.ZodType> = { vocabulary: Vocabulary, family: FamilyRecord, patent: PatentRecord, text: PatentText, knowledge: KnowledgeRecord, reference: ReferenceRecord };
const idOf = ({ kind, content, id }: StoredRecord): string => {
  const c = content as Record<string, string>;
  return { vocabulary: id, family: c.family_id, patent: c.doc_id, text: c.doc_id, knowledge: c.record_id, reference: c.ref_id }[kind]!;
};
type Parsed = { data: unknown; record: StoredRecord } | { problems: string[] };
/** 记录整条替换，不就地修改，所以同一条只核对一次格式 */
const parsed = new WeakMap<StoredRecord, Parsed>();
function parse(record: StoredRecord): Parsed {
  let found = parsed.get(record);
  if (!found) {
    const result = SCHEMA[record.kind].safeParse(record.content);
    if (!result.success) found = { problems: describeError(result.error) };
    else if (idOf(record) !== record.id) found = { problems: [`编号 ${record.id} 与内容里的 ${idOf(record)} 不一致`] };
    else {
      // 各栏按格式的先后排好，校验值与先后有关
      const own: StoredRecord = { ...record, content: plain(result.data as object) };
      found = { data: result.data, record: own };
      parsed.set(own, found);
    }
    parsed.set(record, found);
  }
  return found;
}

/** 编号里的数按大小排，其余按字符 */
const collator = new Intl.Collator('en', { numeric: true });
const byKey = (a: StoredRecord, b: StoredRecord) => collator.compare(a.id, b.id) || (a.id < b.id ? -1 : 1);

export function buildLibrary(root: string, stored: Iterable<StoredRecord>): Library {
  const library = emptyLibrary(root);
  const { issues } = library;
  const families = new Map<string, Family>();
  const texts = new Map<string, PatentText>();
  const patents: { where: string; record: PatentRecord }[] = [];
  for (const one of [...stored].sort(byKey)) {
    const result = parse(one);
    const where = fileOf(one);
    if ('problems' in result) {
      library.records.set(recordKey(one.kind, one.id), one);
      // 这几类一个文件里有很多条，须写明是哪一条
      const which = ['knowledge', 'reference'].includes(one.kind) ? `${one.id}：` : '';
      issues.push(...result.problems.map((message): Issue => ({ level: 'error', where, message: `${which}${message}` })));
      continue;
    }
    const { data } = result;
    library.records.set(recordKey(one.kind, one.id), result.record);
    if (one.kind === 'vocabulary') library.vocabulary = data as Vocabulary;
    else if (one.kind === 'family') families.set(one.id, { where, record: data as FamilyRecord, patents: [] });
    else if (one.kind === 'patent') patents.push({ where, record: data as PatentRecord });
    else if (one.kind === 'text') texts.set(one.id, data as PatentText);
    else if (one.kind === 'knowledge') library.knowledge.push({ where, record: data as KnowledgeRecord });
    else library.references.push({ where, record: data as ReferenceRecord });
  }
  const problem = (where: string, message: string) => issues.push({ level: 'error', where, message });
  for (const { where, record } of patents) {
    const family = families.get(record.family_id);
    const text = texts.get(record.doc_id);
    texts.delete(record.doc_id);
    if (!family) problem(where, `家族 ${record.family_id} 不存在`);
    else if (!text && record.parse_state !== 'not_fetched' && record.parse_state !== 'failed') problem(where, '没有全文；只有未取到原文和解析失败的可以没有全文');
    else {
      if (text && record.parse_state === 'not_fetched') problem(where, '标为未取到原文，却有全文');
      family.patents.push({ where, record, text: text ?? { doc_id: record.doc_id, publication: record.effective_publication, claims: [], description: '' } });
    }
  }
  for (const id of texts.keys()) problem(`${id}.text.json`, '只有全文，没有专利记录');
  // 同一家族里的先后与文件名的先后相同
  for (const family of families.values()) {
    family.patents.sort((a, b) => (a.record.doc_id < b.record.doc_id ? -1 : 1));
    library.families.push(family);
  }
  return library;
}

/** 改动做完以后的样子，不存 */
export function applyChanges(library: Library, changes: Changes): Library {
  if (!changes.size) return library;
  const records = new Map(library.records);
  for (const [key, record] of changes) {
    if (record) records.set(key, record);
    else records.delete(key);
  }
  return { ...buildLibrary(library.root, records.values()), ...(library.revision === undefined ? {} : { revision: library.revision }) };
}

export const errorsIn = (library: Library): Issue[] => checkLibrary(library).filter((i) => i.level === 'error');
export const listErrors = (errors: Issue[]) => errors.map((e) => `${e.where}  ${e.message}`).join('\n');
/** 改好以后有哪些不合格的地方 */
export const tryChanges = (library: Library, changes: Changes): Issue[] => (changes.size ? errorsIn(applyChanges(library, changes)) : []);
/** 写进去通不过检查的，不保存 */
export function mustPass(library: Library, changes: Changes): void {
  const errors = tryChanges(library, changes);
  if (errors.length) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${listErrors(errors)}`);
}
