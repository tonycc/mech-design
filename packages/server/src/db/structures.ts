import { compareStructure } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray, or, type SQL, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { checkCountries, findGaps } from './coverage.ts';
import { inUse, isDisabled } from './overrides.ts';
import { claimsOf, patentsInSlots } from './patents.ts';
import { designKnowledge, domainVocabularies, patentDocuments } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

export interface StructureQuery {
  domain: string;
  slot: string;
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

const { searchText: _, ...fields } = getTableColumns(designKnowledge);
/** 不含已停用的 */
const knowledgeWhere = (tx: Tx, where: SQL | undefined) => tx.select(fields).from(designKnowledge).where(and(inUse, where)).orderBy(designKnowledge.recordId);

/**
 * 一个部位的各种结构，对照所选国家的专利逐件给出结果。结果由程序现算，不存库。
 * 白灯专利（含本公司查册失效的）也列出，但不比对，comparison 为 null；外观设计不比对，只给件数。
 * patents 是该部位的全部专利，没有录入结构时也照样列出。uncovered 不为空时，没有查到专利不代表没有风险。
 */
export async function findStructures(db: Db, { domain, slot, countries, on }: StructureQuery) {
  if (!countries.length) throw new UserError('请先选择生产地或销售地');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const found = await findStructuresIn(tx, { domain, slots: [slot], countries, on });
    return { ...found, uncovered: found.uncovered.map((g) => g.country) };
  });
}

/** 适用于其中任一部位的结构，对照这些部位的全部专利；uncovered 逐个部位给出 */
export async function findStructuresIn(tx: Tx, { domain, slots, countries, on }: Omit<StructureQuery, 'slot'> & { slots: string[] }) {
  const structures = await knowledgeWhere(
    tx,
    and(eq(designKnowledge.kind, 'structure'), eq(designKnowledge.domainId, domain), or(...slots.map((slot) => sql`${designKnowledge.appliesTo} @> ${JSON.stringify({ component_slots: [slot] })}::jsonb`))),
  );
  const relatedIds = [...new Set(structures.flatMap((s) => s.relatedRecords))];
  const related = relatedIds.length ? await knowledgeWhere(tx, inArray(designKnowledge.recordId, relatedIds)) : [];
  const disabled = relatedIds.length ? await tx.select({ recordId: designKnowledge.recordId, kind: designKnowledge.kind }).from(designKnowledge).where(and(isDisabled, inArray(designKnowledge.recordId, relatedIds))) : [];
  const rows = await patentsInSlots(tx, { domain, slots, countries });
  const compared = rows.filter((r) => r.patent.patentRightType !== 'design');
  const claims = await claimsOf(tx, compared.map((r) => r.patent.docId));
  const vocabularies = await tx.select().from(domainVocabularies).where(inArray(domainVocabularies.domainId, [domain, 'common']));
  const terms = vocabularies.flatMap((v) => v.structureTerms);
  const summary = ({ patent, right, light, reason, conflict }: (typeof rows)[number]) => ({
    country: right.country,
    docId: patent.docId,
    title: patent.title,
    textLanguage: patent.textLanguage,
    effectivePublication: patent.effectivePublication,
    light,
    reason,
    conflict: Boolean(conflict),
  });
  return {
    structures: structures.map((structure) => ({
      structure,
      related: related.filter((k) => structure.relatedRecords.includes(k.recordId)),
      /** 相关知识中已停用的是哪几类，免得页面写成“未录入” */
      disabledKinds: [...new Set(disabled.filter((k) => structure.relatedRecords.includes(k.recordId)).map((k) => k.kind))],
      results: compared.map((row) => ({
        ...summary(row),
        comparison:
          row.light === 'WHITE'
            ? null
            : compareStructure(
                { structureTerms: structure.structureTerms!, equivalenceRisk: structure.equivalenceRisk },
                { parseState: row.patent.parseState, claims: claims.filter((c) => c.docId === row.patent.docId) },
                terms,
              ),
      })),
    })),
    patents: compared.map(summary),
    designs: new Set(rows.filter((r) => r.patent.patentRightType === 'design').map((r) => r.patent.docId)).size,
    uncovered: await findGaps(tx, [{ domain, slots }], countries, on),
  };
}

export interface SymptomQuery {
  symptom: string;
  /** 生产地和销售地。只用来列出未覆盖的部位，不筛掉其他国家的专利 */
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

/**
 * 从故障现象查到失效模式、涉及的结构和相关专利家族。
 * uncovered 是登记该现象的品类未覆盖的“部位 × 国家”；没给国家时为 null，表示无法判断，不是没有缺口。
 */
export async function findBySymptom(db: Db, { symptom, countries, on }: SymptomQuery) {
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const vocabularies = await tx.select().from(domainVocabularies);
    // 升级后还没重新导入时，这一列全是空的
    if (!vocabularies.some((v) => v.symptomTags.length)) throw new UserError('库里还没有故障现象，请先运行 pnpm records:import');
    const owner = vocabularies.find((v) => v.symptomTags.some((t) => t.id === symptom));
    const tag = owner?.symptomTags.find((t) => t.id === symptom);
    if (!owner || !tag) throw new UserError(`故障现象 ${symptom} 没有登记`);
    const tagged = JSON.stringify([symptom]);
    const failureModes = await knowledgeWhere(tx, sql`${designKnowledge.symptomTags} @> ${tagged}::jsonb`);
    const ids = new Set(failureModes.map((k) => k.recordId));
    const structures = (await knowledgeWhere(tx, eq(designKnowledge.kind, 'structure'))).filter((s) => s.relatedRecords.some((r) => ids.has(r)));
    const families = await tx
      .selectDistinct({ familyId: patentDocuments.familyId, title: patentDocuments.title, assigneeOrAuthor: patentDocuments.assigneeOrAuthor })
      .from(patentDocuments)
      .where(sql`${patentDocuments.symptomTags} @> ${tagged}::jsonb`)
      .orderBy(patentDocuments.familyId);
    const uncovered = countries.length ? await findGaps(tx, [{ domain: owner.domainId, slots: owner.componentSlots }], countries, on) : null;
    return { symptom: tag, failureModes, structures, families, uncovered };
  });
}
