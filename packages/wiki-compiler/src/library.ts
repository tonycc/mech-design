import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
  type ComponentSlot, CoverageFile, type CoverageRecord, describeError, DomainVocabulary, FamilyRecord, KnowledgeFile, type KnowledgeRecord,
  PatentRecord, PatentText, type ReferenceRecord, type StructureTerm, StructureTermsFile, type SymptomTag,
} from '@mech-design/shared';
import { parse } from 'yaml';
import type { z } from 'zod';
import { COMMON, recordKey, plain, type StoredRecord } from './records.ts';

export { COMMON };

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
  packageId: string;
  record: FamilyRecord;
  patents: PatentFile[];
}
export interface Vocabulary {
  name: string;
  componentSlots: ComponentSlot[];
  slots: Set<string>;
  architectures: Set<string> | undefined;
  terms: StructureTerm[];
  symptoms: SymptomTag[];
}
/** 全部知识：通用的加每个品类的。平时取自数据库，见 record-store.ts；导入和检查时取自文件，见 readLibrary */
export interface Library {
  /** 原件所在的目录，专利记录里的原件路径相对于它 */
  root: string;
  /** 取自数据库时的修订号，写入时用来认出其间有没有别的改动 */
  revision?: number;
  /** 上面各项都由这些记录整理得出。改动以它为准 */
  records: Map<string, StoredRecord>;
  /** 读取时发现的问题；读不出来的记录不会出现在下面的清单里 */
  issues: Issue[];
  vocabularies: Map<string, Vocabulary>;
  families: Family[];
  knowledge: { where: string; packageId: string; record: KnowledgeRecord }[];
  references: { where: string; record: ReferenceRecord }[];
  coverage: { where: string; packageId: string; record: CoverageRecord }[];
}

export const commonVocabulary = (terms: StructureTerm[]): Vocabulary => ({ name: '通用', componentSlots: [], slots: new Set(), architectures: undefined, terms, symptoms: [] });
export const vocabularyOf = (id: string, v: DomainVocabulary | undefined): Vocabulary => ({
  name: v?.name ?? id,
  componentSlots: v?.component_slots ?? [],
  slots: new Set(v?.component_slots.map((s) => s.id)),
  architectures: v?.sub_architectures && new Set(v.sub_architectures.map((a) => a.id)),
  terms: v?.structure_terms ?? [],
  symptoms: v?.symptom_tags ?? [],
});
export const coverageId = (domain: string, { component_slot, country }: Pick<CoverageRecord, 'component_slot' | 'country'>) => `${domain}/${component_slot}/${country}`;

const TEXT = '.text.json';
const DOMAIN_ENTRIES = [
  'domain_schema.yaml', 'metrics_and_test_methods.yaml', 'solver_manifest.yaml', 'solvers', 'goal_to_brief_rules.yaml', 'overlay.md',
  'domain_redlines.yaml', 'brief_templates', 'raw', 'records', 'wiki',
];
// wiki/ 是以前的版本由记录生成的页面，现在页面只在数据库里，不读它
const COMMON_ENTRIES = ['structure_terms.yaml', 'raw', 'records', 'wiki'];

/** 从文件读取，用于导入和检查；运行中的系统不读文件 */
export function readLibrary(root: string): Library {
  const issues: Issue[] = [];
  const rel = (path: string) => relative(root, path);
  const error = (path: string, message: string) => issues.push({ level: 'error', where: rel(path), message });
  const library: Library = { root, records: new Map(), issues, vocabularies: new Map(), families: [], knowledge: [], references: [], coverage: [] };
  const keep = (kind: StoredRecord['kind'], id: string, domainId: string, content: object) => library.records.set(recordKey(kind, id), { kind, id, domainId, content: plain(content) });

  const read = <S extends z.ZodType>(path: string, schema: S): z.output<S> | undefined => {
    try {
      const source = readFileSync(path, 'utf8');
      const result = schema.safeParse(path.endsWith('.json') ? JSON.parse(source) : parse(source));
      if (result.success) return result.data;
      for (const message of describeError(result.error)) error(path, message);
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

  const readRecords = (packageId: string, dir: string) => {
    expectOnly(join(dir, 'records/patents'), 'dir', () => true);
    expectOnly(join(dir, 'records/knowledge'), 'file', (n) => n.endsWith('.yaml'));
    for (const e of existsSync(join(dir, 'records')) ? readdirSync(join(dir, 'records'), { withFileTypes: true }) : []) {
      const known = e.isDirectory() ? ['patents', 'knowledge'].includes(e.name) : e.name === 'coverage.yaml';
      if (!known && !e.name.startsWith('.')) error(join(dir, 'records', e.name), '名称不符合约定，内容不会被读取');
    }
    for (const path of list(join(dir, 'records/patents'), 'dir')) {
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
          keep('patent', patent.doc_id, packageId, patent);
          if (hasText) keep('text', patent.doc_id, packageId, text);
        }
      }
      if (!record) continue;
      if (record.family_id !== basename(path)) error(path, `目录名与 family_id ${record.family_id} 不一致`);
      library.families.push({ where: rel(path), packageId, record, patents });
      keep('family', record.family_id, packageId, record);
    }
    for (const path of list(join(dir, 'records/knowledge'), 'file')) {
      if (!path.endsWith('.yaml')) continue;
      const file = read(path, KnowledgeFile);
      for (const record of file?.knowledge ?? []) {
        library.knowledge.push({ where: rel(path), packageId, record });
        keep('knowledge', record.record_id, packageId, record);
      }
      for (const record of file?.references ?? []) {
        library.references.push({ where: rel(path), record });
        keep('reference', record.ref_id, packageId, record);
      }
    }
    const coverage = join(dir, 'records/coverage.yaml');
    if (existsSync(coverage)) {
      for (const record of read(coverage, CoverageFile)?.coverage ?? []) {
        library.coverage.push({ where: rel(coverage), packageId, record });
        keep('coverage', coverageId(packageId, record), packageId, record);
      }
    }
  };

  const entries = (dir: string, known: readonly string[]) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) if (!name.startsWith('.') && !known.includes(name)) error(join(dir, name), '名称不符合约定，内容不会被读取');
  };
  const common = join(root, COMMON);
  entries(common, COMMON_ENTRIES);
  expectOnly(join(root, 'domains'), 'dir', () => true);
  const commonTerms = join(common, 'structure_terms.yaml');
  const shared = existsSync(commonTerms) ? read(commonTerms, StructureTermsFile) : undefined;
  if (shared) keep('domain', COMMON, COMMON, shared);
  library.vocabularies.set(COMMON, commonVocabulary(shared?.structure_terms ?? []));
  for (const dir of list(join(root, 'domains'), 'dir')) {
    entries(dir, DOMAIN_ENTRIES);
    const vocabulary = read(join(dir, 'domain_schema.yaml'), DomainVocabulary);
    if (vocabulary) keep('domain', basename(dir), basename(dir), vocabulary);
    library.vocabularies.set(basename(dir), vocabularyOf(basename(dir), vocabulary));
    readRecords(basename(dir), dir);
  }
  readRecords(COMMON, common);
  return library;
}
