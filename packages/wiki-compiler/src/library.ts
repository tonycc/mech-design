import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { describeError, FamilyRecord, KnowledgeFile, type KnowledgeRecord, PatentRecord, PatentText, type ReferenceRecord, Vocabulary } from '@mech-design/shared';
import { parse } from 'yaml';
import type { z } from 'zod';
import { plain, recordKey, type StoredRecord, VOCABULARY } from './records.ts';

export interface Issue {
  level: 'error' | 'warning';
  where: string;
  message: string;
}
export interface PatentFile {
  where: string;
  record: PatentRecord;
  text: PatentText;
}
export interface Family {
  where: string;
  record: FamilyRecord;
  patents: PatentFile[];
}
/** 全部知识。平时取自数据库，见 build-library.ts；导入和检查时取自文件，见 readLibrary */
export interface Library {
  /** 原件所在的目录，专利记录里的原件路径相对于它 */
  root: string;
  /** 取自数据库时的修订号，写入时用来认出其间有没有别的改动 */
  revision?: number;
  /** 上面各项都由这些记录整理得出。改动以它为准 */
  records: Map<string, StoredRecord>;
  /** 读取时发现的问题；读不出来的记录不会出现在下面的清单里 */
  issues: Issue[];
  vocabulary: Vocabulary;
  families: Family[];
  knowledge: { where: string; record: KnowledgeRecord }[];
  references: { where: string; record: ReferenceRecord }[];
}

/** 文件写法里的最上层；originals 是原件，不在这里读 */
export const TOP_ENTRIES = ['vocabulary.yaml', 'records', 'originals'];
/** 按品类存放的旧写法 */
export const isOldEntry = (name: string) => name === 'common' || name === 'domains';
const OLD_FORMAT = '格式已不支持：这是以前按品类和部位存放的记录文件。需要其中的专利时，请按专利号重新抓取';
const OLD_FIELDS = ['domain_slots', 'slots_checked', 'slots_checked_claims', 'slots_pending', 'component_slots'];
const isOld = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && Object.entries(value).some(([key, v]) => (!Array.isArray(value) && OLD_FIELDS.includes(key)) || isOld(v));
const TEXT = '.text.json';

export const emptyLibrary = (root: string): Library => ({ root, records: new Map(), issues: [], vocabulary: { structure_terms: [], symptom_tags: [] }, families: [], knowledge: [], references: [] });

/** 从文件读取，用于导入和检查；运行中的系统不读文件 */
export function readLibrary(root: string): Library {
  const library = emptyLibrary(root);
  const { issues } = library;
  const rel = (path: string) => relative(root, path);
  const error = (path: string, message: string) => issues.push({ level: 'error', where: rel(path), message });
  const keep = (kind: StoredRecord['kind'], id: string, content: object) => library.records.set(recordKey(kind, id), { kind, id, content: plain(content) });

  const read = <S extends z.ZodType>(path: string, schema: S): z.output<S> | undefined => {
    try {
      const source = readFileSync(path, 'utf8');
      const value: unknown = path.endsWith('.json') ? JSON.parse(source) : parse(source);
      const result = schema.safeParse(value);
      if (result.success) return result.data;
      if (isOld(value)) error(path, OLD_FORMAT);
      else for (const message of describeError(result.error)) error(path, message);
    } catch (e) {
      error(path, `无法读取：${(e as Error).message}`);
    }
    return undefined;
  };
  const list = (path: string, kind: 'dir' | 'file'): string[] =>
    existsSync(path)
      ? readdirSync(path, { withFileTypes: true })
          .filter((e) => !e.name.startsWith('.') && (kind === 'dir' ? e.isDirectory() : e.isFile()))
          .map((e) => join(path, e.name))
          .sort()
      : [];

  /** 放错位置或写错名字的内容不会被读到，导入时会当成已删除，所以必须报错 */
  const expectOnly = (path: string, kind: 'dir' | 'file', allowed: (name: string) => boolean) => {
    if (!existsSync(path)) return;
    for (const e of readdirSync(path, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      if (kind === 'dir' ? !e.isDirectory() : !e.isFile()) error(join(path, e.name), kind === 'dir' ? '这里只能放目录' : '这里只能放文件');
      else if (!allowed(e.name)) error(join(path, e.name), '名称不符合约定，内容不会被读取');
    }
  };

  for (const e of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
    if (e.name.startsWith('.') || TOP_ENTRIES.includes(e.name)) continue;
    error(join(root, e.name), isOldEntry(e.name) ? OLD_FORMAT : '名称不符合约定，内容不会被读取');
  }
  const vocabulary = join(root, 'vocabulary.yaml');
  if (existsSync(vocabulary)) {
    const found = read(vocabulary, Vocabulary);
    if (found) {
      library.vocabulary = found;
      keep('vocabulary', VOCABULARY, found);
    }
  }
  expectOnly(join(root, 'records/patents'), 'dir', () => true);
  expectOnly(join(root, 'records/knowledge'), 'file', (n) => n.endsWith('.yaml'));
  for (const e of existsSync(join(root, 'records')) ? readdirSync(join(root, 'records'), { withFileTypes: true }) : []) {
    const known = e.isDirectory() && ['patents', 'knowledge'].includes(e.name);
    if (!known && !e.name.startsWith('.')) error(join(root, 'records', e.name), '名称不符合约定，内容不会被读取');
  }
  for (const path of list(join(root, 'records/patents'), 'dir')) {
    const record = read(join(path, 'family.yaml'), FamilyRecord);
    expectOnly(path, 'file', (n) => n.endsWith('.yaml') || n.endsWith(TEXT));
    const files = list(path, 'file').map((f) => basename(f)).filter((f) => f.endsWith('.yaml') || f.endsWith(TEXT));
    const patents: PatentFile[] = [];
    const ids = new Set(files.filter((f) => f !== 'family.yaml').map((f) => f.replace(/(\.text\.json|\.yaml)$/, '')));
    for (const id of ids) {
      const yamlPath = join(path, `${id}.yaml`);
      if (!files.includes(`${id}.yaml`)) {
        error(join(path, id), '每个申请须同时有 .yaml 和 .text.json');
        continue;
      }
      const patent = read(yamlPath, PatentRecord);
      const hasText = files.includes(id + TEXT);
      if (patent && !hasText && patent.parse_state !== 'not_fetched' && patent.parse_state !== 'failed') {
        error(join(path, id), '每个申请须同时有 .yaml 和 .text.json；只有未取到原文和解析失败的可以没有全文');
        continue;
      }
      if (patent && hasText && patent.parse_state === 'not_fetched') error(yamlPath, '标为未取到原文，却有全文文件');
      const text = hasText ? read(join(path, id + TEXT), PatentText) : patent && { doc_id: patent.doc_id, publication: patent.effective_publication, claims: [], description: '' };
      if (patent && patent.doc_id !== id) error(yamlPath, `文件名与 doc_id ${patent.doc_id} 不一致`);
      if (patent && text) {
        patents.push({ where: rel(yamlPath), record: patent, text });
        keep('patent', patent.doc_id, patent);
        if (hasText) keep('text', patent.doc_id, text);
      }
    }
    if (!record) continue;
    if (record.family_id !== basename(path)) error(path, `目录名与 family_id ${record.family_id} 不一致`);
    library.families.push({ where: rel(path), record, patents });
    keep('family', record.family_id, record);
  }
  for (const path of list(join(root, 'records/knowledge'), 'file')) {
    if (!path.endsWith('.yaml')) continue;
    const file = read(path, KnowledgeFile);
    for (const record of file?.knowledge ?? []) {
      library.knowledge.push({ where: rel(path), record });
      keep('knowledge', record.record_id, record);
    }
    for (const record of file?.references ?? []) {
      library.references.push({ where: rel(path), record });
      keep('reference', record.ref_id, record);
    }
  }
  return library;
}
