import { type ClaimElement, explainLight, LIGHT_ORDER, normalizeSearch, patentVersion, searchWords, termLabel, type TermPresence } from '@mech-design/shared';
import { and, desc, eq, getTableColumns, inArray, ne, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { checkCountries, countUnchecked, findGaps } from './coverage.ts';
import { loadCustomerChecks } from './customer.ts';
import { disabledOn, inUse, isDisabled } from './overrides.ts';
import { patentsInSlots } from './patents.ts';
import { designKnowledge, domainOverrides, domainVocabularies, patentClaims, patentDocuments, patentRights } from './schema.ts';
import { matches } from './search.ts';
import { snapshot, type Tx } from './snapshot.ts';
import { describeSources } from './sources.ts';
import { findStructuresIn } from './structures.ts';

export interface Place {
  /** 生产地和销售地 */
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

const { searchText: _k, ...knowledgeFields } = getTableColumns(designKnowledge);
const { searchText: _p, description: _d, ...patentFields } = getTableColumns(patentDocuments);

/** 品类排在前面，通用部分最后 */
export async function vocabulariesOf(tx: Tx) {
  const rows = await tx.select().from(domainVocabularies).orderBy(sql`${domainVocabularies.domainId} = 'common'`, domainVocabularies.domainId);
  if (!rows.length) throw new UserError('知识库还没有导入，请重新启动门户');
  if (rows.some((v) => !v.name)) throw new UserError('数据库已升级，请重新启动门户');
  return rows;
}

const familyColumns = { familyId: patentDocuments.familyId, title: patentDocuments.title, assigneeOrAuthor: patentDocuments.assigneeOrAuthor, domainSlots: patentDocuments.domainSlots };

/** 目录：全部品类、部位、专利家族和各类设计知识的条数。某一类全部停用时 n 为 0 */
export async function getCatalog(db: Db) {
  return snapshot(db, async (tx) => {
    const vocabularies = await vocabulariesOf(tx);
    const documents = await tx.select(familyColumns).from(patentDocuments).orderBy(patentDocuments.familyId, patentDocuments.docId);
    const counts = await tx.select({ kind: designKnowledge.kind, n: sql<number>`(count(*) filter (where ${inUse}))::int` }).from(designKnowledge).where(ne(designKnowledge.kind, 'structure')).groupBy(designKnowledge.kind);
    return {
      domains: vocabularies.map((v) => ({
        id: v.domainId,
        name: v.name,
        slots: v.componentSlots.map((id) => ({ id, name: v.slotNames[id] ?? id })),
        terms: v.structureTerms.map((t) => ({ id: t.id, name: t.name, shortName: termLabel(t, true), candidate: Boolean(t.candidate) })),
        symptoms: v.symptomTags,
        // 一个家族可以属于多个品类，各处都列
        families: [...new Map(documents.filter((d) => d.domainSlots[v.domainId]?.length).map(({ familyId, title, assigneeOrAuthor }) => [familyId, { familyId, title, assigneeOrAuthor }])).values()],
      })),
      knowledge: counts,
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

/** 一个部位：各种结构的专利风险、失效模式（含通用的）和相关家族。没选国家时 risks 为 null */
export async function getSlot(db: Db, { domain, slot, countries, on }: Place & { domain: string; slot: string }) {
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const vocabulary = (await vocabulariesOf(tx)).find((v) => v.domainId === domain);
    if (!vocabulary?.componentSlots.includes(slot)) return null;
    const failureModes = await tx
      .select(knowledgeFields)
      .from(designKnowledge)
      .where(and(inUse, eq(designKnowledge.kind, 'failure_mode'), inArray(designKnowledge.domainId, [domain, 'common']), sql`${designKnowledge.appliesTo} @> ${JSON.stringify({ component_slots: [slot] })}::jsonb`))
      .orderBy(designKnowledge.recordId);
    const families = await tx
      .select(familyColumns)
      .from(patentDocuments)
      .where(sql`${patentDocuments.domainSlots} @> ${JSON.stringify({ [domain]: [slot] })}::jsonb`)
      .orderBy(patentDocuments.familyId);
    const risks = countries.length ? await findStructuresIn(tx, { domain, slots: [slot], countries, on }) : null;
    return {
      failureModes: await describeSources(tx, failureModes),
      families: [...new Map(families.map(({ familyId, title, assigneeOrAuthor }) => [familyId, { familyId, title, assigneeOrAuthor }])).values()],
      unchecked: await countUnchecked(tx, [{ domain, slots: [slot] }]),
      risks: risks && { ...risks, uncovered: risks.uncovered.map((g) => g.country) },
    };
  });
}

/** 一种结构在各国的结果、原文和相关知识，对照它适用的全部部位的专利；没选国家时 results 和 uncovered 为 null */
export async function getStructure(db: Db, { recordId, countries, on }: Place & { recordId: string }) {
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const [structure] = await tx.select(knowledgeFields).from(designKnowledge).where(and(eq(designKnowledge.recordId, recordId), eq(designKnowledge.kind, 'structure')));
    if (!structure) return null;
    const vocabularies = await vocabulariesOf(tx);
    const slots = structure.appliesTo!.component_slots;
    const found = countries.length ? await findStructuresIn(tx, { domain: structure.domainId, slots, countries, on }) : null;
    const related = structure.relatedRecords.length
      ? await tx.select({ knowledge: knowledgeFields, disabled: isDisabled }).from(designKnowledge).where(inArray(designKnowledge.recordId, structure.relatedRecords)).orderBy(designKnowledge.recordId)
      : [];
    const has = (presence: TermPresence) => vocabularies.flatMap((v) => v.structureTerms).filter((t) => structure.structureTerms![t.id] === presence);
    return {
      structure,
      /** 该结构含有的标准用语中，各自包括哪些具体零件 */
      includes: has('yes').filter((t) => t.includes.length).map((t) => ({ name: t.short_name ?? t.name, parts: t.includes })),
      related: await describeSources(tx, related.filter((r) => !r.disabled).map((r) => r.knowledge)),
      /** 相关知识中已停用的是哪几类，免得页面写成“未录入” */
      disabledKinds: [...new Set(related.filter((r) => r.disabled).map((r) => r.knowledge.kind))],
      results: found && found.structures.find((s) => s.structure.recordId === recordId)!.results,
      uncovered: found?.uncovered ?? null,
      unchecked: await countUnchecked(tx, [{ domain: structure.domainId, slots }]),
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
    const names = new Map((await vocabulariesOf(tx)).flatMap((v) => v.structureTerms).map((t) => [t.id, termLabel(t)]));
    const cited = await tx
      .select(knowledgeFields)
      .from(designKnowledge)
      .where(and(inUse, ne(designKnowledge.kind, 'structure'), sql`exists (select 1 from jsonb_array_elements_text(${designKnowledge.sources}) s where ${inArray(sql`split_part(s, '#', 1)`, members.map((m) => m.docId))})`))
      .orderBy(designKnowledge.recordId);
    const element = (e: ClaimElement) => ({ id: e.id, quote: e.source_clause_quote, feature: e.feature, species: e.covered_mechanical_species ?? [], terms: e.structure_terms.map((t) => names.get(t) ?? t) });
    return {
      patent,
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

/** 家族里排在最前的一件，供目录按家族打开 */
/** 打开家族时先看哪一件：优先已拆解技术特征的 */
export async function getFamilyHead(db: Db, familyId: string) {
  const split = sql`exists (select 1 from ${patentClaims} where ${patentClaims.docId} = ${patentDocuments.docId} and jsonb_array_length(${patentClaims.elements}) > 0)`;
  const [first] = await db.select({ docId: patentDocuments.docId }).from(patentDocuments).where(eq(patentDocuments.familyId, familyId)).orderBy(desc(split), patentDocuments.country, patentDocuments.docId).limit(1);
  return first ?? null;
}

type FamilyRow = Pick<Awaited<ReturnType<typeof patentsInSlots>>[number], 'right' | 'light' | 'reason'> & {
  patent: Pick<typeof patentDocuments.$inferSelect, 'docId' | 'familyId' | 'title' | 'assigneeOrAuthor' | 'effectivePublication' | 'patentRightType'>;
};

/** 按家族归拢；外观设计不列，只计件数 */
async function groupByFamily(tx: Tx, rows: FamilyRow[]) {
  const vocabulary = new Map((await vocabulariesOf(tx)).flatMap((v) => v.structureTerms).map((t) => [t.id, t]));
  const familyIds = [...new Set(rows.map((r) => r.patent.familyId))];
  const claims = familyIds.length
    ? await tx
        .select({ familyId: patentDocuments.familyId, elements: patentClaims.elements })
        .from(patentClaims)
        .innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId))
        .where(inArray(patentDocuments.familyId, familyIds))
        .orderBy(patentClaims.docId, patentClaims.claimNo)
    : [];
  return familyIds.map((familyId) => {
    const own = rows.filter((r) => r.patent.familyId === familyId);
    const terms = new Set(claims.filter((c) => c.familyId === familyId).flatMap((c) => c.elements ?? []).flatMap((e) => e.structure_terms));
    return {
      familyId,
      title: own[0]!.patent.title,
      assigneeOrAuthor: own[0]!.patent.assigneeOrAuthor,
      terms: [...terms].filter((t) => !vocabulary.get(t)?.candidate).map((t) => vocabulary.get(t)?.name ?? t),
      candidates: [...terms].flatMap((t) => (vocabulary.get(t)?.candidate ? [vocabulary.get(t)!.name] : [])),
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

/** 按部位和国家列出有效和待查的专利；已确认失效的不列 */
export async function listPatents(db: Db, { domain, slot, countries, on }: Place & { domain: string; slot: string }) {
  if (!countries.length) throw new UserError('请先选择生产地或销售地');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const rows = (await patentsInSlots(tx, { domain, slots: [slot], countries })).filter((r) => r.light !== 'WHITE');
    return {
      families: await groupByFamily(tx, rows),
      uncovered: (await findGaps(tx, [{ domain, slots: [slot] }], countries, on)).map((g) => g.country),
      unchecked: await countUnchecked(tx, [{ domain, slots: [slot] }]),
    };
  });
}

/** 所有品类中经查册确认失效的专利，含本公司查册失效的；与客户查册结论不一致的不列 */
export async function listExpired(db: Db) {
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
    return groupByFamily(tx, lit.filter((r) => r.light === 'WHITE'));
  });
}

/** 各件专利在所选国家的法律状态，按品类分组，外观设计不列 */
export async function getStatusMatrix(db: Db, countries: string[]) {
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const vocabularies = await vocabulariesOf(tx);
    const documents = await tx.select(patentFields).from(patentDocuments).where(ne(patentDocuments.patentRightType, 'design')).orderBy(patentDocuments.familyId, patentDocuments.country, patentDocuments.docId);
    const rights = countries.length ? await tx.select().from(patentRights).where(inArray(patentRights.country, countries)) : [];
    const checks = await loadCustomerChecks(tx);
    return vocabularies.flatMap((v) => {
      const patents = documents
        .filter((d) => documents.some((m) => m.familyId === d.familyId && m.domainSlots[v.domainId]?.length))
        .map((d) => ({
          docId: d.docId,
          effectivePublication: d.effectivePublication,
          lights: Object.fromEntries(rights.filter((r) => r.docId === d.docId).map((r) => [r.country, checks.light(d, r)])),
        }));
      return patents.length ? [{ domain: v.domainId, name: v.name, patents }] : [];
    });
  });
}

/**
 * 按描述查故障：现象名称或失效模式的文字里含有全部查询词的都算。
 * 也给出涉及的结构和出现该现象的专利家族。uncovered 为 null 表示没给国家，无法判断。
 */
export async function findFailures(db: Db, { text, countries, on }: Place & { text: string }) {
  const words = searchWords(text);
  if (!words.length) throw new UserError('请输入要查找的现象');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const vocabularies = await vocabulariesOf(tx);
    const has = (name: string) => words.every(({ word, same }) => [word, ...same].some((w) => normalizeSearch(name).includes(w)));
    const symptoms = vocabularies.flatMap((v) => v.symptomTags).filter((s) => has(s.name));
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
      uncovered: countries.length ? await findGaps(tx, vocabularies.map((v) => ({ domain: v.domainId, slots: v.componentSlots })), countries, on) : null,
    };
  });
}
