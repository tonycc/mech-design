import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
  CoverageFile, type CoverageRecord, describeError, DomainVocabulary, FamilyRecord, KnowledgeFile, type KnowledgeRecord,
  PatentRecord, PatentText, type StructureTerm, StructureTermsFile,
} from '@mech-design/shared';
import { parse } from 'yaml';
import type { z } from 'zod';

/** 跨品类通用知识所在的目录，也是它在数据库里的 domain_id */
export const COMMON = 'common';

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
  slots: Set<string>;
  architectures: Set<string> | undefined;
  terms: StructureTerm[];
}
/** 仓库里的全部知识：common/ 加每个 domains/<id>/ */
export interface Library {
  root: string;
  /** 读文件时发现的问题；读不出来的记录不会出现在下面的清单里 */
  issues: Issue[];
  vocabularies: Map<string, Vocabulary>;
  families: Family[];
  knowledge: { where: string; packageId: string; record: KnowledgeRecord }[];
  coverage: { where: string; packageId: string; record: CoverageRecord }[];
}

const TEXT = '.text.json';

export function readLibrary(root: string): Library {
  const issues: Issue[] = [];
  const rel = (path: string) => relative(root, path);
  const error = (path: string, message: string) => issues.push({ level: 'error', where: rel(path), message });
  const library: Library = { root, issues, vocabularies: new Map(), families: [], knowledge: [], coverage: [] };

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

  const readRecords = (packageId: string, dir: string) => {
    for (const path of list(join(dir, 'records/patents'), 'file')) error(path, '专利须放在家族目录里');
    for (const path of list(join(dir, 'records/patents'), 'dir')) {
      const record = read(join(path, 'family.yaml'), FamilyRecord);
      const files = list(path, 'file').map((f) => basename(f));
      const patents: PatentFile[] = [];
      const ids = new Set(files.filter((f) => f !== 'family.yaml').map((f) => f.replace(/(\.text\.json|\.yaml)$/, '')));
      for (const id of ids) {
        const yamlPath = join(path, `${id}.yaml`);
        if (!files.includes(`${id}.yaml`) || !files.includes(id + TEXT)) {
          error(join(path, id), '每个申请须同时有 .yaml 和 .text.json');
          continue;
        }
        const patent = read(yamlPath, PatentRecord);
        const text = read(join(path, id + TEXT), PatentText);
        if (patent && patent.doc_id !== id) error(yamlPath, `文件名与 doc_id ${patent.doc_id} 不一致`);
        if (patent && text) patents.push({ where: rel(yamlPath), record: patent, text });
      }
      if (!record) continue;
      if (record.family_id !== basename(path)) error(path, `目录名与 family_id ${record.family_id} 不一致`);
      library.families.push({ where: rel(path), packageId, record, patents });
    }
    for (const path of list(join(dir, 'records/knowledge'), 'file')) {
      for (const record of read(path, KnowledgeFile)?.knowledge ?? []) library.knowledge.push({ where: rel(path), packageId, record });
    }
    const coverage = join(dir, 'records/coverage.yaml');
    if (existsSync(coverage)) {
      for (const record of read(coverage, CoverageFile)?.coverage ?? []) library.coverage.push({ where: rel(coverage), packageId, record });
    }
  };

  const common = join(root, COMMON);
  const commonTerms = join(common, 'structure_terms.yaml');
  library.vocabularies.set(COMMON, {
    slots: new Set(),
    architectures: undefined,
    terms: (existsSync(commonTerms) && read(commonTerms, StructureTermsFile)?.structure_terms) || [],
  });
  for (const dir of list(join(root, 'domains'), 'dir')) {
    const vocabulary = read(join(dir, 'domain_schema.yaml'), DomainVocabulary);
    library.vocabularies.set(basename(dir), {
      slots: new Set(vocabulary?.component_slots),
      architectures: vocabulary?.sub_architectures && new Set(vocabulary.sub_architectures.map((a) => a.id)),
      terms: vocabulary?.structure_terms ?? [],
    });
    readRecords(basename(dir), dir);
  }
  readRecords(COMMON, common);
  return library;
}
