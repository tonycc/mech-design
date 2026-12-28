import {
  CLAIM_KINDS, type ClaimElement, GRANT_STATES, KNOWLEDGE_KINDS, type KnowledgeRecord, PARSE_STATES, PATENT_RIGHT_TYPES, type PatentRecord,
  OFFICIAL_CHECK_RESULTS, type ReferenceRecord, SOURCE_STATUSES, type SourceQuote, STATUS_LIGHTS, type StructureTerm, type SymptomTag, type TermPresence,
} from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import {
  boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text,
} from 'drizzle-orm/pg-core';
import { oneOf } from './one-of.ts';

// 以下 7 张表的内容全部来自 records/，导入时整体替换；账号、查册等数据另建表，见 customer-schema.ts
export * from './customer-schema.ts';

/** 检索用文本，导入时由 searchText 生成。旧库迁移后为空，须重新导入 */
const searchColumn = () => text('search_text').notNull().default('');

/** 每个品类一行，通用部分为 common；标准用语和记录在同一次导入里更新 */
export const domainVocabularies = pgTable('domain_vocabularies', {
  domainId: text('domain_id').primaryKey(),
  /** 品类和部位的中文名。旧库迁移后为空，须重新导入 */
  name: text('name').notNull().default(''),
  componentSlots: jsonb('component_slots').$type<string[]>().notNull(),
  slotNames: jsonb('slot_names').$type<Record<string, string>>().notNull().default({}),
  structureTerms: jsonb('structure_terms').$type<StructureTerm[]>().notNull(),
  symptomTags: jsonb('symptom_tags').$type<SymptomTag[]>().notNull().default([]),
});

export const patentDocuments = pgTable(
  'patent_documents',
  {
    docId: text('doc_id').primaryKey(),
    familyId: text('family_id').notNull(),
    title: text('title').notNull(),
    assigneeOrAuthor: text('assignee_or_author').notNull(),
    membersCheckedOn: date('members_checked_on').notNull(),
    applicableArchitectures: jsonb('applicable_architectures').$type<string[]>().notNull(),
    symptomTags: jsonb('symptom_tags').$type<string[]>().notNull().default([]),
    country: text('country').notNull(),
    patentRightType: text('patent_right_type', { enum: PATENT_RIGHT_TYPES }).notNull(),
    publications: jsonb('publications').$type<string[]>().notNull(),
    effectivePublication: text('effective_publication').notNull(),
    textLanguage: text('text_language').notNull(),
    parseState: text('parse_state', { enum: PARSE_STATES }).notNull(),
    /** 自动拆解没有通过的原因 */
    splitProblem: text('split_problem'),
    sameModelReview: boolean('same_model_review').notNull().default(false),
    reviewedBy: text('reviewed_by'),
    reviewedOn: date('reviewed_on'),
    /** 还没取全、会自动再取的公开号；本来就没有公开文本的为空 */
    awaiting: text('awaiting'),
    grantState: text('grant_state', { enum: GRANT_STATES }).notNull(),
    relations: jsonb('relations').$type<PatentRecord['relations']>().notNull(),
    domainSlots: jsonb('domain_slots').$type<Record<string, string[]>>().notNull(),
    /** 所在家族还没有按哪些部位标注过：品类 → 部位。导入时算好，同族各件相同 */
    slotsUnchecked: jsonb('slots_unchecked').$type<Record<string, string[]>>().notNull().default({}),
    sourceUrl: text('source_url').notNull(),
    evidenceAnchors: jsonb('evidence_anchors').$type<PatentRecord['evidence_anchors']>(),
    /** 与美国版权利要求相比的差异 */
    scopeVsUs: text('scope_vs_us'),
    description: text('description').notNull(),
    descriptionComplete: boolean('description_complete').notNull().default(true),
    searchText: searchColumn(),
  },
  (t) => [
    index('patent_documents_family').on(t.familyId),
    index('patent_documents_slots').using('gin', t.domainSlots),
    oneOf('patent_right_type_valid', t.patentRightType, PATENT_RIGHT_TYPES),
    oneOf('patent_parse_state_valid', t.parseState, PARSE_STATES),
    oneOf('patent_grant_state_valid', t.grantState, GRANT_STATES),
  ],
);

export const patentRights = pgTable(
  'patent_rights',
  {
    docId: text('doc_id').notNull().references(() => patentDocuments.docId),
    country: text('country').notNull(),
    publicSourceStatus: text('public_source_status', { enum: SOURCE_STATUSES }).notNull(),
    officialRegisterVerified: boolean('official_register_verified').notNull(),
    statusLight: text('status_light', { enum: STATUS_LIGHTS }).notNull(),
    estExpiry: date('est_expiry'),
    note: text('note'),
    checkedBy: text('checked_by'),
    checkedOn: date('checked_on'),
    registerName: text('register_name'),
    queryRef: text('query_ref'),
  },
  (t) => [
    primaryKey({ columns: [t.docId, t.country] }),
    index('patent_rights_country').on(t.country),
    oneOf('patent_source_status_valid', t.publicSourceStatus, SOURCE_STATUSES),
    oneOf('patent_status_light_valid', t.statusLight, STATUS_LIGHTS),
    check(
      'white_light_needs_register_check',
      sql`${t.statusLight} <> 'WHITE' or (${t.officialRegisterVerified} and ${t.checkedBy} is not null and ${t.checkedOn} is not null)`,
    ),
  ],
);

export const patentClaims = pgTable(
  'patent_claims',
  {
    docId: text('doc_id').notNull().references(() => patentDocuments.docId),
    claimNo: integer('claim_no').notNull(),
    kind: text('kind', { enum: CLAIM_KINDS }).notNull(),
    /** 程序判断不了，类型由人确认 */
    kindConfirmed: boolean('kind_confirmed').notNull().default(false),
    refersTo: jsonb('refers_to').$type<number[]>().notNull(),
    text: text('text').notNull(),
    elements: jsonb('elements').$type<ClaimElement[]>(),
    scopeDifferenceNote: text('scope_difference_note'),
    /** 原文或要件变了才变，标准用语增减不影响 */
    contentHash: text('content_hash').notNull(),
    searchText: searchColumn(),
  },
  (t) => [primaryKey({ columns: [t.docId, t.claimNo] }), oneOf('patent_claim_kind_valid', t.kind, CLAIM_KINDS)],
);

export const patentCoverage = pgTable(
  'patent_coverage',
  {
    domainId: text('domain_id').notNull(),
    country: text('country').notNull(),
    componentSlot: text('component_slot').notNull(),
    query: text('query').notNull(),
    dataSource: text('data_source').notNull(),
    searchedOn: date('searched_on').notNull(),
    officialCheckResult: text('official_check_result', { enum: OFFICIAL_CHECK_RESULTS }),
    officialCheckNote: text('official_check_note'),
    checkedBy: text('checked_by'),
    validUntil: date('valid_until').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.domainId, t.country, t.componentSlot] }),
    oneOf('coverage_check_result_valid', t.officialCheckResult, OFFICIAL_CHECK_RESULTS),
  ],
);

export const designKnowledge = pgTable(
  'design_knowledge',
  {
    recordId: text('record_id').primaryKey(),
    domainId: text('domain_id').notNull(),
    kind: text('kind', { enum: KNOWLEDGE_KINDS }).notNull(),
    statement: text('statement').notNull(),
    literalCheck: text('literal_check'),
    subArchitecture: text('sub_architecture'),
    appliesTo: jsonb('applies_to').$type<KnowledgeRecord['applies_to']>(),
    metric: text('metric'),
    value: doublePrecision('value'),
    unit: text('unit'),
    severity: text('severity'),
    requiredMeasure: text('required_measure'),
    symptomTags: jsonb('symptom_tags').$type<string[]>().notNull().default([]),
    /** 以下三列只用于结构方案；各国结果由程序现算，不入库 */
    structureTerms: jsonb('structure_terms').$type<Record<string, TermPresence>>(),
    equivalenceRisk: text('equivalence_risk'),
    relatedRecords: jsonb('related_records').$type<string[]>().notNull().default([]),
    sources: jsonb('sources').$type<string[]>().notNull(),
    /** 从专利提炼的附逐字原文 */
    sourceQuotes: jsonb('source_quotes').$type<SourceQuote[]>(),
    /** 提炼以后所引的原文或各国比对结果变了，等待重新提炼 */
    sourceChanged: boolean('source_changed').notNull().default(false),
    /** sources 中非专利来源的出处 */
    citedReferences: jsonb('cited_references').$type<ReferenceRecord[]>().notNull(),
    conditions: text('conditions').notNull(),
    credibility: text('credibility').notNull(),
    reviewedBy: text('reviewed_by'),
    reviewedOn: date('reviewed_on'),
    /** 不含核对人和日期 */
    contentHash: text('content_hash').notNull(),
    searchText: searchColumn(),
  },
  (t) => [
    index('design_knowledge_metric').on(t.domainId, t.metric, t.value),
    oneOf('knowledge_kind_valid', t.kind, KNOWLEDGE_KINDS),
    check('structure_needs_terms', sql`(${t.kind} = 'structure') = (${t.structureTerms} is not null)`),
    check('knowledge_needs_source', sql`jsonb_array_length(${t.sources}) > 0`),
    check('knowledge_value_needs_unit', sql`${t.value} is null or (${t.metric} is not null and ${t.unit} is not null)`),
  ],
);

export const wikiPages = pgTable('wiki_pages', {
  slug: text('slug').primaryKey(),
  domainId: text('domain_id').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  /** 所引记录的编号与编译时的校验值 */
  citations: jsonb('citations').$type<{ record: string; hash: string }[]>().notNull(),
  stale: boolean('stale').notNull(),
});
