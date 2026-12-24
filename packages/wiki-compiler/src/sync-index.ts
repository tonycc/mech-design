import { claimContentHash, compactNumber, type KnowledgeRecord, recordHash, type ReferenceRecord, searchText, withConfirmedKinds } from '@mech-design/shared';
import { type Db, schema } from '@mech-design/server';
import { getTableColumns, type InferInsertModel, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { checkLibrary, expandRights } from './check.ts';
import { awaited } from './family-records.ts';
import type { Library } from './library.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const CHUNK = 200;

/** 写入全部行，已有的更新；返回一个函数，用来删除这次没有的行，并给出删除条数 */
async function put<T extends PgTable>(tx: Tx, table: T, keys: PgColumn[], rows: InferInsertModel<T>[]): Promise<() => Promise<number>> {
  const columns = Object.entries(getTableColumns(table));
  const set = Object.fromEntries(
    columns.filter(([, c]) => !keys.includes(c)).map(([name, c]) => [name, sql`excluded.${sql.identifier(c.name)}`]),
  );
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx
      .insert(table)
      .values(rows.slice(i, i + CHUNK) as never)
      .onConflictDoUpdate({ target: keys, set: set as never });
  }
  const names = columns.filter(([, c]) => keys.includes(c)).map(([name, c]) => ({ name, c }));
  const kept = JSON.stringify(rows.map((r) => Object.fromEntries(names.map(({ name, c }) => [c.name, (r as Record<string, unknown>)[name]]))));
  const match = sql.join(
    names.map(({ c }) => sql`kept.${sql.identifier(c.name)} = ${c}`),
    sql` and `,
  );
  const shape = sql.join(names.map(({ c }) => sql`${sql.identifier(c.name)} ${sql.raw(c.getSQLType())}`), sql`, `);
  return async () => {
    const result = await tx
      .delete(table)
      .where(sql`not exists (select 1 from jsonb_to_recordset(${kept}::jsonb) as kept(${shape}) where ${match})`);
    return result.rowCount ?? 0;
  };
}

/** 引用的非专利出处 */
const citedBy = (record: KnowledgeRecord, references: Map<string, ReferenceRecord>) => [...new Set(record.sources.map((s) => s.split('#')[0]!))].flatMap((id) => references.get(id) ?? []);
const referencesOf = (library: Library) => new Map(library.references.map(({ record }) => [record.ref_id, record]));
/** 核对没有改变内容，所以不含核对人和日期 */
const contentOf = ({ reviewed_by: _by, reviewed_on: _on, ...content }: KnowledgeRecord, cited: ReferenceRecord[]) => recordHash([content, cited]);
/** 与库里 design_knowledge.content_hash 相同的校验值，用来判断文件里的这条是否已经发布 */
export const knowledgeHash = (library: Library, record: KnowledgeRecord): string => contentOf(record, citedBy(record, referencesOf(library)));

/**
 * 把整套知识导入数据库，只写知识表。全部在一个事务里完成：任何一处不合格就整体不导入。
 * 导入后知识表与文件完全一致，文件里已删除的记录也会从库里删除。
 */
export async function importLibrary(db: Db | Tx, library: Library) {
  const errors = checkLibrary(library).filter((i) => i.level === 'error');
  if (errors.length) throw new Error(`有 ${errors.length} 处不合格，未导入：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
  const patents = library.families.flatMap((f) => f.patents.map((p) => ({ family: f.record, ...p })));
  if (!patents.length && !library.knowledge.length) throw new Error('没有找到任何记录，未导入');

  const symptomNames = new Map([...library.vocabularies.values()].flatMap((v) => v.symptoms).map((s) => [s.id, s.name]));
  const namesOf = (tags: string[]) => tags.map((t) => symptomNames.get(t));
  const documents = patents.map(({ family, record, text }) => ({
    docId: record.doc_id,
    familyId: record.family_id,
    title: family.title,
    assigneeOrAuthor: family.assignee_or_author,
    membersCheckedOn: family.members_checked_on,
    applicableArchitectures: family.applicable_architectures,
    symptomTags: family.symptom_tags,
    country: record.country,
    patentRightType: record.patent_right_type,
    publications: record.publications,
    effectivePublication: record.effective_publication,
    textLanguage: record.text_language,
    parseState: record.parse_state,
    splitProblem: record.split_problem ?? null,
    sameModelReview: record.same_model_review ?? false,
    reviewedBy: record.reviewed_by ?? null,
    reviewedOn: record.reviewed_on ?? null,
    awaiting: awaited(record, text) ?? null,
    grantState: record.grant_state,
    relations: record.relations,
    domainSlots: record.domain_slots,
    sourceUrl: record.source_url,
    evidenceAnchors: record.evidence_anchors ?? null,
    scopeVsUs: record.scope_vs_us ?? null,
    description: text.description,
    descriptionComplete: !text.description_incomplete,
    searchText: searchText([
      family.title,
      family.assignee_or_author,
      ...namesOf(family.symptom_tags),
      ...[record.doc_id, ...record.publications].flatMap((n) => [n, compactNumber(n)]),
      text.description,
    ]),
  }));
  const rights = patents.flatMap(({ record }) =>
    expandRights(record).map((r) => ({
      docId: record.doc_id,
      country: r.country,
      publicSourceStatus: r.public_source_status,
      officialRegisterVerified: r.official_register_verified,
      statusLight: r.status_light,
      estExpiry: r.est_expiry ?? null,
      note: r.note ?? null,
      checkedBy: r.checked_by ?? null,
      checkedOn: r.checked_on ?? null,
    })),
  );
  const claims = patents.flatMap(({ record, text }) => {
    const split = new Map(record.independent_claims.map((c) => [c.claim_no, c]));
    return withConfirmedKinds(record, text).claims.map((c) => {
      const elements = split.get(c.claim_no)?.elements ?? null;
      return {
        docId: record.doc_id,
        claimNo: c.claim_no,
        kind: c.kind,
        refersTo: c.refers_to,
        text: c.text,
        elements,
        scopeDifferenceNote: split.get(c.claim_no)?.scope_difference_note ?? null,
        contentHash: claimContentHash(c.text, elements),
        searchText: searchText([
          c.text,
          ...(elements ?? []).flatMap((e) => [e.feature, e.genus_term, ...(e.covered_mechanical_species ?? [])]),
        ]),
      };
    });
  });
  const coverage = library.coverage.map(({ packageId, record: r }) => ({
    domainId: packageId,
    country: r.country,
    componentSlot: r.component_slot,
    query: r.query,
    dataSource: r.data_source,
    searchedOn: r.searched_on,
    officialCheckResult: r.official_check_result,
    officialCheckNote: r.official_check_note ?? null,
    checkedBy: r.checked_by,
    validUntil: r.valid_until,
  }));
  const references = referencesOf(library);
  const knowledge = library.knowledge.map(({ packageId, record: r }) => {
    const cited = citedBy(r, references);
    return {
      recordId: r.record_id,
      domainId: packageId,
      kind: r.kind,
      statement: r.statement,
      literalCheck: r.literal_check ?? null,
      subArchitecture: r.sub_architecture ?? null,
      appliesTo: r.applies_to ?? null,
      metric: r.metric ?? null,
      value: r.value ?? null,
      unit: r.unit ?? null,
      severity: r.severity ?? null,
      requiredMeasure: r.required_measure ?? null,
      symptomTags: r.symptom_tags,
      structureTerms: r.structure_terms ?? null,
      equivalenceRisk: r.equivalence_risk ?? null,
      relatedRecords: r.related_records,
      sources: r.sources,
      citedReferences: cited,
      conditions: r.conditions,
      credibility: r.credibility,
      reviewedBy: r.reviewed_by,
      reviewedOn: r.reviewed_on ?? null,
      contentHash: contentOf(r, cited),
      searchText: searchText([r.statement, r.literal_check, r.required_measure, r.equivalence_risk, r.conditions, ...namesOf(r.symptom_tags)]),
    };
  });

  const vocabularies = [...library.vocabularies].map(([domainId, v]) => ({
    domainId, name: v.name, componentSlots: [...v.slots], slotNames: Object.fromEntries(v.componentSlots.map((s) => [s.id, s.name])),
    structureTerms: v.terms, symptomTags: v.symptoms,
  }));

  const deleted = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('mech-design:import'))`);
    const s = schema;
    const prune = {
      vocabularies: await put(tx, s.domainVocabularies, [s.domainVocabularies.domainId], vocabularies),
      patents: await put(tx, s.patentDocuments, [s.patentDocuments.docId], documents),
      rights: await put(tx, s.patentRights, [s.patentRights.docId, s.patentRights.country], rights),
      claims: await put(tx, s.patentClaims, [s.patentClaims.docId, s.patentClaims.claimNo], claims),
      coverage: await put(tx, s.patentCoverage, [s.patentCoverage.domainId, s.patentCoverage.country, s.patentCoverage.componentSlot], coverage),
      knowledge: await put(tx, s.designKnowledge, [s.designKnowledge.recordId], knowledge),
    };
    // 法律状态和权利要求引用专利，须先删
    return {
      rights: await prune.rights(),
      claims: await prune.claims(),
      patents: await prune.patents(),
      coverage: await prune.coverage(),
      knowledge: await prune.knowledge(),
      vocabularies: await prune.vocabularies(),
    };
  });
  const written = { patents: documents.length, rights: rights.length, claims: claims.length, coverage: coverage.length, knowledge: knowledge.length, vocabularies: vocabularies.length };
  return { written, deleted };
}
