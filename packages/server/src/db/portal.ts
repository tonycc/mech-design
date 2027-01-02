import { type ClaimElement, explainLight, LIGHT_ORDER, normalizeSearch, patentVersion, searchWords, termLabel, type TermPresence } from '@mech-design/shared';
import { and, desc, eq, getTableColumns, inArray, ne, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { loadCustomerChecks } from './customer.ts';
import { disabledOn, inUse, isDisabled } from './overrides.ts';
import { patentsIn } from './patents.ts';
import { designKnowledge, domainOverrides, patentClaims, patentDocuments, patentRights } from './schema.ts';
import { checkCountries, stockIn } from './scope.ts';
import { matches, searchLibrary } from './search.ts';
import { snapshot, type Tx } from './snapshot.ts';
import { describeSources } from './sources.ts';
import { findStructuresIn } from './structures.ts';
import { familySummaries } from './summaries.ts';
import { readVocabulary } from './vocabulary.ts';

const { searchText: _k, ...knowledgeFields } = getTableColumns(designKnowledge);
const { searchText: _p, description: _d, ...patentFields } = getTableColumns(patentDocuments);

const familyColumns = { familyId: patentDocuments.familyId, title: patentDocuments.title, assigneeOrAuthor: patentDocuments.assigneeOrAuthor };

/** 目录：全部专利家族、结构方案、故障现象和各类设计知识的条数。某一类全部停用时 n 为 0 */
export async function getCatalog(db: Db) {
  return snapshot(db, async (tx) => {
    const families = await tx.selectDistinctOn([patentDocuments.familyId], familyColumns).from(patentDocuments).orderBy(patentDocuments.familyId, patentDocuments.docId);
    const structures = await tx.select({ recordId: designKnowledge.recordId, statement: designKnowledge.statement }).from(designKnowledge).where(eq(designKnowledge.kind, 'structure')).orderBy(designKnowledge.recordId);
    const counts = await tx.select({ kind: designKnowledge.kind, n: sql<number>`(count(*) filter (where ${inUse}))::int` }).from(designKnowledge).where(ne(designKnowledge.kind, 'structure')).groupBy(designKnowledge.kind);
    const { structureTerms, symptomTags } = await readVocabulary(tx);
    return {
      families, structures, symptoms: symptomTags, knowledge: counts,
      /** 页面显示用语的名称；confirmed 表示有人确认过，不只是模型取的 */
      terms: structureTerms.map((t) => ({ id: t.id, shortName: termLabel(t, true), confirmed: !t.candidate })),
    };
  });
}

/** 设计知识，不含结构方案。withDisabled 时连同已停用的一起列出，供研发负责人恢复 */
export async function listKnowledge(db: Db, { withDisabled = false }: { withDisabled?: boolean } = {}) {
  return snapshot(db, async (tx) => {
    const rows = await tx
      .select({ knowledge: knowledgeFields, disabled: { by: domainOverrides.setBy, on: domainOverrides.setOn } })
      .from(designKnowledge)
      .leftJoin(domainOverrides, disabledOn)
      .where(and(ne(designKnowledge.kind, 'structure'), withDisabled ? undefined : inUse))
      .orderBy(designKnowledge.recordId);
    return describeSources(tx, rows.map(({ knowledge, disabled }) => ({ ...knowledge, disabled })));
  });
}

/** 一种结构在各国的结果、原文和相关知识；没选国家时 results 为 null */
export async function getStructure(db: Db, { recordId, countries }: { recordId: string; countries: string[] }) {
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const [structure] = await tx.select(knowledgeFields).from(designKnowledge).where(and(eq(designKnowledge.recordId, recordId), eq(designKnowledge.kind, 'structure')));
    if (!structure) return null;
    const { structureTerms: terms } = await readVocabulary(tx);
    const found = countries.length ? await findStructuresIn(tx, { countries, recordId }) : null;
    const nameOf = new Map(terms.map((t) => [t.id, termLabel(t, true)]));
    const related = structure.relatedRecords.length
      ? await tx.select({ knowledge: knowledgeFields, disabled: isDisabled }).from(designKnowledge).where(inArray(designKnowledge.recordId, structure.relatedRecords)).orderBy(designKnowledge.recordId)
      : [];
    const has = (presence: TermPresence) => terms.filter((t) => structure.structureTerms![t.id] === presence);
    return {
      structure,
      /** 该结构含有的标准用语中，各自包括哪些具体零件 */
      includes: has('yes').filter((t) => t.includes.length).map((t) => ({ name: t.short_name ?? t.name, parts: t.includes.map((id) => nameOf.get(id) ?? id) })),
      related: await describeSources(tx, related.filter((r) => !r.disabled).map((r) => r.knowledge)),
      /** 相关知识中已停用的是哪几类，免得页面写成“未录入” */
      disabledKinds: [...new Set(related.filter((r) => r.disabled).map((r) => r.knowledge.kind))],
      results: found?.structures[0]?.results ?? null,
      stock: await stockIn(tx, countries),
    };
  });
}

type Right = typeof patentRights.$inferSelect;
/** product 是不计客户查册时的结果，与客户结论不一致时一并列出；outdated 表示登记“失效”后有新的公开文本 */
const lit = (patent: { parseState: typeof patentDocuments.$inferSelect['parseState'] }, right: Right, checks: Awaited<ReturnType<typeof loadCustomerChecks>>) => {
  const { light, reason } = explainLight(patent, right);
  return { ...right, product: { light, reason }, ...checks.of(right.docId, right.country), outdated: checks.needsRecheck(right.docId, right.country), conflict: false, ...checks.light(patent, right) };
};
const byLight = <T extends { light: keyof typeof LIGHT_ORDER }>(a: T, b: T) => LIGHT_ORDER[a.light] - LIGHT_ORDER[b.light];

/** 一件专利：同族各件、各国法律状态（含本公司查册）、权利要求与技术特征、说明书 */
export async function getPatent(db: Db, docId: string) {
  return snapshot(db, async (tx) => {
    const [patent] = await tx.select({ ...patentFields, description: patentDocuments.description }).from(patentDocuments).where(eq(patentDocuments.docId, docId));
    if (!patent) return null;
    const members = await tx.select(patentFields).from(patentDocuments).where(eq(patentDocuments.familyId, patent.familyId)).orderBy(patentDocuments.country, patentDocuments.docId);
    const checks = await loadCustomerChecks(tx);
    const rights = await tx
      .select()
      .from(patentRights)
      .where(inArray(patentRights.docId, members.map((m) => m.docId)))
      .orderBy(patentRights.country);
    const { searchText: _s, ...claimFields } = getTableColumns(patentClaims);
    const claims = await tx.select(claimFields).from(patentClaims).where(eq(patentClaims.docId, docId)).orderBy(patentClaims.claimNo);
    const names = new Map((await readVocabulary(tx)).structureTerms.map((t) => [t.id, termLabel(t)]));
    const cited = await tx
      .select(knowledgeFields)
      .from(designKnowledge)
      .where(and(inUse, ne(designKnowledge.kind, 'structure'), sql`exists (select 1 from jsonb_array_elements_text(${designKnowledge.sources}) s where ${inArray(sql`split_part(s, '#', 1)`, members.map((m) => m.docId))})`))
      .orderBy(designKnowledge.recordId);
    const element = (e: ClaimElement) => ({ id: e.id, quote: e.source_clause_quote, feature: e.feature, species: e.covered_mechanical_species ?? [], terms: e.structure_terms.map((t) => names.get(t) ?? t) });
    return {
      patent,
      summary: (await familySummaries(tx, [patent.familyId])).get(patent.familyId)!,
      /** 处理时带回来，核对看到的是不是现在的内容 */
      version: patentVersion(patent, claims),
      members: members.map((m) => ({
        docId: m.docId,
        country: m.country,
        effectivePublication: m.effectivePublication,
        light: rights.filter((r) => r.docId === m.docId).map((r) => lit(m, r, checks)).sort(byLight)[0]?.light ?? null,
      })),
      rights: rights.filter((r) => r.docId === docId).map((r) => lit(patent, r, checks)).sort(byLight),
      claims: claims.map(({ contentHash: _c, ...c }) => ({ ...c, elements: c.elements?.map(element) ?? null })),
      /** 出自本家族的设计知识 */
      knowledge: await describeSources(tx, cited),
    };
  });
}

/** 任务取到的整个家族，各件一行 */
export const listFamilyPatents = (db: Db, familyId: string) =>
  snapshot(db, async (tx) => {
    const patents = await tx.select(patentFields).from(patentDocuments).where(eq(patentDocuments.familyId, familyId)).orderBy(patentDocuments.country, patentDocuments.docId);
    if (!patents.length) return [];
    const ids = patents.map((p) => p.docId);
    const rights = await tx.select().from(patentRights).where(inArray(patentRights.docId, ids)).orderBy(patentRights.country);
    const claims = await tx.select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, kind: patentClaims.kind, features: sql<number>`coalesce(jsonb_array_length(${patentClaims.elements}), 0)::int` }).from(patentClaims).where(inArray(patentClaims.docId, ids)).orderBy(patentClaims.claimNo);
    const checks = await loadCustomerChecks(tx);
    return patents.map((p) => {
      const own = claims.filter((c) => c.docId === p.docId);
      const lights = new Map<string, { light: keyof typeof LIGHT_ORDER; reason: string; countries: number }>();
      for (const { light, reason } of rights.filter((r) => r.docId === p.docId).map((r) => lit(p, r, checks)).sort(byLight)) {
        const same = lights.get(light + reason);
        if (same) same.countries += 1;
        else lights.set(light + reason, { light, reason, countries: 1 });
      }
      return {
        docId: p.docId, country: p.country, publication: p.effectivePublication, parseState: p.parseState, type: p.patentRightType, title: p.title,
        claims: own.filter((c) => c.kind !== 'deleted').length, independent: own.filter((c) => c.kind === 'independent').map((c) => c.claimNo),
        /** 正在等待重新拆解的，是上一次的结果，不计 */
        features: p.parseState === 'elements_done' ? own.reduce((n, c) => n + c.features, 0) : 0, lights: [...lights.values()],
      };
    });
  });

/** 打开家族时先看哪一件：优先已拆解技术特征的 */
export async function getFamilyHead(db: Db, familyId: string) {
  const split = sql`exists (select 1 from ${patentClaims} where ${patentClaims.docId} = ${patentDocuments.docId} and jsonb_array_length(${patentClaims.elements}) > 0)`;
  const [first] = await db.select({ docId: patentDocuments.docId }).from(patentDocuments).where(eq(patentDocuments.familyId, familyId)).orderBy(desc(split), patentDocuments.country, patentDocuments.docId).limit(1);
  return first ?? null;
}

type FamilyRow = Pick<Awaited<ReturnType<typeof patentsIn>>[number], 'right' | 'light' | 'reason'> & {
  patent: Pick<typeof patentDocuments.$inferSelect, 'docId' | 'familyId' | 'title' | 'assigneeOrAuthor' | 'effectivePublication' | 'patentRightType'>;
};

/** 按家族归拢；外观设计不列，只计件数 */
async function groupByFamily(tx: Tx, rows: FamilyRow[]) {
  const familyIds = [...new Set(rows.map((r) => r.patent.familyId))];
  const summaries = await familySummaries(tx, familyIds);
  return familyIds.map((familyId) => {
    const own = rows.filter((r) => r.patent.familyId === familyId);
    return {
      familyId,
      title: own[0]!.patent.title,
      assigneeOrAuthor: own[0]!.patent.assigneeOrAuthor,
      summary: summaries.get(familyId)!,
      designs: new Set(own.filter((r) => r.patent.patentRightType === 'design').map((r) => r.patent.docId)).size,
      patents: own
        .filter((r) => r.patent.patentRightType !== 'design')
        .map(({ patent, right, light, reason }) => ({
          docId: patent.docId, effectivePublication: patent.effectivePublication, patentRightType: patent.patentRightType,
          country: right.country, estExpiry: right.estExpiry, light, reason,
        })),
    };
  });
}

/** 只留关键词命中的家族，查法与搜索相同；没有关键词的全部留下。total 是筛选以前的家族数 */
async function pick<T extends { familyId: string }>(db: Db, families: T[], q: string) {
  if (!q.trim()) return { families, total: families.length };
  const hits = new Set((await searchLibrary(db, { text: q })).families.map((f) => f.familyId));
  return { families: families.filter((f) => hits.has(f.familyId)), total: families.length };
}

/** 所选国家有效和待查的全部专利，已确认失效的不列。q 为关键词 */
export async function listPatents(db: Db, { countries, q = '' }: { countries: string[]; q?: string }) {
  if (!countries.length) throw new UserError('请先选择生产地或销售地');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const rows = (await patentsIn(tx, countries)).filter((r) => r.light !== 'WHITE');
    return { ...(await pick(tx as unknown as Db, await groupByFamily(tx, rows), q)), stock: await stockIn(tx, countries) };
  });
}

/** 经查册确认失效的专利，含本公司查册失效的；与客户查册结论不一致的不列。q 为关键词 */
export async function listExpired(db: Db, q = '') {
  return snapshot(db, async (tx) => {
    const { description: _x, searchText: _y, ...fields } = getTableColumns(patentDocuments);
    const rows = await tx
      .select({ patent: fields, right: patentRights })
      .from(patentRights)
      .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
      .where(ne(patentDocuments.patentRightType, 'design'))
      .orderBy(patentDocuments.familyId, patentRights.country);
    // 白灯由叠加后的灯号决定，不在查询里按记录的灯号筛
    const checks = await loadCustomerChecks(tx);
    const lit = rows.map((r) => ({ ...r, ...checks.light(r.patent, r.right) }));
    return pick(tx as unknown as Db, await groupByFamily(tx, lit.filter((r) => r.light === 'WHITE')), q);
  });
}

/** 各件专利在所选国家的法律状态，外观设计不列 */
export async function getStatusMatrix(db: Db, countries: string[]) {
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const documents = await tx.select(patentFields).from(patentDocuments).where(ne(patentDocuments.patentRightType, 'design')).orderBy(patentDocuments.familyId, patentDocuments.country, patentDocuments.docId);
    const rights = countries.length ? await tx.select().from(patentRights).where(inArray(patentRights.country, countries)) : [];
    const checks = await loadCustomerChecks(tx);
    return documents.map((d) => ({
      docId: d.docId,
      effectivePublication: d.effectivePublication,
      lights: Object.fromEntries(rights.filter((r) => r.docId === d.docId).map((r) => [r.country, checks.light(d, r)])),
    }));
  });
}

/**
 * 按描述查故障：现象名称或失效模式的文字里含有全部查询词的都算。
 * 也给出涉及的结构和出现该现象的专利家族。
 */
export async function findFailures(db: Db, { text }: { text: string }) {
  const words = searchWords(text);
  if (!words.length) throw new UserError('请输入要查找的现象');
  return snapshot(db, async (tx) => {
    const has = (name: string) => words.every(({ word, same }) => [word, ...same].some((w) => normalizeSearch(name).includes(w)));
    const symptoms = (await readVocabulary(tx)).symptomTags.filter((s) => has(s.name));
    const tags = new Set(symptoms.map((s) => s.id));
    const matched = new Set(
      (await tx.select({ id: designKnowledge.recordId }).from(designKnowledge).where(and(eq(designKnowledge.kind, 'failure_mode'), ...words.map((w) => matches(designKnowledge.searchText, [w.word, ...w.same]))))).map((r) => r.id),
    );
    const all = await tx.select(knowledgeFields).from(designKnowledge).where(and(inUse, inArray(designKnowledge.kind, ['failure_mode', 'structure']))).orderBy(designKnowledge.recordId);
    const failureModes = all.filter((k) => k.kind === 'failure_mode' && (matched.has(k.recordId) || k.symptomTags.some((t) => tags.has(t))));
    const documents = await tx.select({ ...familyColumns, symptomTags: patentDocuments.symptomTags }).from(patentDocuments).orderBy(patentDocuments.familyId);
    const families = documents.filter((d) => d.symptomTags.some((t) => tags.has(t)));
    return {
      failureModes: (await describeSources(tx, failureModes)).map((k) => ({
        ...k,
        structures: all.filter((s) => s.kind === 'structure' && s.relatedRecords.includes(k.recordId)).map(({ recordId, statement }) => ({ recordId, statement })),
      })),
      families: [...new Map(families.map(({ familyId, title, assigneeOrAuthor }) => [familyId, { familyId, title, assigneeOrAuthor }])).values()],
    };
  });
}
