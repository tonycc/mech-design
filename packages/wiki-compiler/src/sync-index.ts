// 由记录整理出查询用的 7 张表，见 server 的 schema.ts

import { claimContentHash, compactNumber, currentWording, searchText, withConfirmedKinds } from '@mech-design/shared';
import { type Db, schema } from '@mech-design/server';
import { getTableColumns, type InferInsertModel, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { errorsIn, listErrors } from './build-library.ts';
import { expandRights } from './check.ts';
import { citedBy, knowledgeHash, patentHash, validReview } from './content-hash.ts';
import { awaited } from './family-records.ts';
import type { Library } from './library.ts';
import { mergedLibrary } from './merged-library.ts';
import { sourceState } from './source-basis.ts';
import { uncheckedSlots } from './unchecked-slots.ts';
import { renderPages } from './weaver-linter.ts';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const CHUNK = 200;

/** 写入全部行，已有的更新；返回一个函数，用来删除这次没有的行，并给出删除条数 */
async function put<T extends PgTable>(tx: Tx, table: T, keys: PgColumn[], rows: InferInsertModel<T>[]): Promise<() => Promise<number>> {
  const columns = Object.entries(getTableColumns(table));
  const set = Object.fromEntries(
    columns.filter(([, c]) => !keys.includes(c)).map(([name, c]) => [name, sql`excluded.${sql.identifier(c.name)}`]),
  );
  // 每次改动都整理全部内容，没有变的行不重写，免得反复更新全文索引
  const rest = columns.filter(([, c]) => !keys.includes(c)).map(([, c]) => c);
  const changed = sql`(${sql.join(rest, sql`, `)}) is distinct from (${sql.join(rest.map((c) => sql`excluded.${sql.identifier(c.name)}`), sql`, `)})`;
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx
      .insert(table)
      .values(rows.slice(i, i + CHUNK) as never)
      .onConflictDoUpdate({ target: keys, set: set as never, setWhere: changed });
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

/** 把整套知识整理进查询用的表，须与写入记录在同一事务里。整理后与 library 完全一致，多余的行删去 */
export async function deriveTables(tx: Tx, records: Library) {
  const errors = errorsIn(records);
  if (errors.length) throw new Error(`有 ${errors.length} 处不合格，未导入：\n${listErrors(errors)}`);
  const library = mergedLibrary(records);
  const patents = library.families.flatMap((f) => f.patents.map((p) => ({ family: f.record, ...p })));

  const symptomNames = new Map([...library.vocabularies.values()].flatMap((v) => v.symptoms).map((s) => [s.id, s.name]));
  const namesOf = (tags: string[]) => tags.map((t) => symptomNames.get(t));
  const unchecked = new Map(library.families.map((f) => [f.record.family_id, uncheckedSlots(library, f)]));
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
    ...validReview(record, patentHash({ record, text })),
    awaiting: awaited(record, text) ?? null,
    grantState: record.grant_state,
    relations: record.relations,
    domainSlots: record.domain_slots,
    slotsUnchecked: unchecked.get(record.family_id)!,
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
      registerName: r.register_name ?? null,
      queryRef: r.query_ref ?? null,
    })),
  );
  const claims = patents.flatMap(({ record, text }) => {
    const split = new Map(record.independent_claims.map((c) => [c.claim_no, c]));
    const confirmed = new Set(record.confirmed_claim_kinds?.map((c) => c.claim_no));
    return withConfirmedKinds(record, text).claims.map((c) => {
      const elements = split.get(c.claim_no)?.elements ?? null;
      return {
        docId: record.doc_id,
        claimNo: c.claim_no,
        kind: c.kind,
        kindConfirmed: confirmed.has(c.claim_no),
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
  const knowledge = library.knowledge.map(({ packageId, record: r }, i) => {
    // 归并不算改过内容
    const contentHash = knowledgeHash(library, records.knowledge[i]!.record);
    return {
      recordId: r.record_id,
      domainId: packageId,
      kind: r.kind,
      statement: r.statement,
      literalCheck: r.literal_check === undefined ? null : currentWording(r.literal_check),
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
      sourceQuotes: r.source_quotes ?? null,
      sourceChanged: sourceState(library, r)?.changed ?? false,
      citedReferences: citedBy(library, r),
      conditions: r.conditions,
      credibility: r.credibility,
      ...validReview(r, contentHash),
      contentHash,
      searchText: searchText([r.statement, r.literal_check && currentWording(r.literal_check), r.required_measure, r.equivalence_risk, r.conditions, ...namesOf(r.symptom_tags)]),
    };
  });

  const vocabularies = [...library.vocabularies].map(([domainId, v]) => ({
    domainId, name: v.name, componentSlots: [...v.slots], slotNames: Object.fromEntries(v.componentSlots.map((s) => [s.id, s.name])),
    structureTerms: v.terms, symptomTags: v.symptoms,
  }));

  const pages = renderPages(library);

  const s = schema;
  const prune = {
    vocabularies: await put(tx, s.domainVocabularies, [s.domainVocabularies.domainId], vocabularies),
    patents: await put(tx, s.patentDocuments, [s.patentDocuments.docId], documents),
    rights: await put(tx, s.patentRights, [s.patentRights.docId, s.patentRights.country], rights),
    claims: await put(tx, s.patentClaims, [s.patentClaims.docId, s.patentClaims.claimNo], claims),
    coverage: await put(tx, s.patentCoverage, [s.patentCoverage.domainId, s.patentCoverage.country, s.patentCoverage.componentSlot], coverage),
    knowledge: await put(tx, s.designKnowledge, [s.designKnowledge.recordId], knowledge),
    pages: await put(tx, s.wikiPages, [s.wikiPages.slug], pages),
  };
  // 法律状态和权利要求引用专利，须先删
  const deleted = {
    rights: await prune.rights(),
    claims: await prune.claims(),
    patents: await prune.patents(),
    coverage: await prune.coverage(),
    knowledge: await prune.knowledge(),
    vocabularies: await prune.vocabularies(),
    pages: await prune.pages(),
  };
  const written = { patents: documents.length, rights: rights.length, claims: claims.length, coverage: coverage.length, knowledge: knowledge.length, vocabularies: vocabularies.length, pages: pages.length };
  return { written, deleted };
}
