import { compareStructure, relatedTerms } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray, type SQL, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { inUse, isDisabled } from './overrides.ts';
import { claimsOf, patentsIn } from './patents.ts';
import { designKnowledge, patentDocuments } from './schema.ts';
import { checkCountries, stockIn } from './scope.ts';
import { snapshot, type Tx } from './snapshot.ts';
import { readVocabulary } from './vocabulary.ts';

const { searchText: _, ...fields } = getTableColumns(designKnowledge);
/** 不含已停用的 */
const knowledgeWhere = (tx: Tx, where: SQL | undefined) => tx.select(fields).from(designKnowledge).where(and(inUse, where)).orderBy(designKnowledge.recordId);

/** 全部结构方案对照所选国家的全部专利 */
export async function findStructures(db: Db, { countries }: { countries: string[] }) {
  if (!countries.length) throw new UserError('请先选择生产地或销售地');
  checkCountries(countries);
  return snapshot(db, async (tx) => ({ ...(await findStructuresIn(tx, { countries })), stock: await stockIn(tx, countries) }));
}

/**
 * 各种结构对照所选国家的专利，逐件给出结果。结果由程序现算，不存库。recordId 只看这一种结构。
 * related 为 false 的是整个家族与这种结构没有一个共同用语，没有比对；还没有拆解的照样算有关，结果是“看原文”。
 * 白灯专利（含本公司查册失效的）也列出，但不比对，comparison 为 null；外观设计不比对，只给件数。
 */
export async function findStructuresIn(tx: Tx, { countries, recordId }: { countries: string[]; recordId?: string }) {
  const structures = await knowledgeWhere(tx, and(eq(designKnowledge.kind, 'structure'), recordId === undefined ? undefined : eq(designKnowledge.recordId, recordId)));
  const relatedIds = [...new Set(structures.flatMap((s) => s.relatedRecords))];
  const related = relatedIds.length ? await knowledgeWhere(tx, inArray(designKnowledge.recordId, relatedIds)) : [];
  const disabled = relatedIds.length ? await tx.select({ recordId: designKnowledge.recordId, kind: designKnowledge.kind }).from(designKnowledge).where(and(isDisabled, inArray(designKnowledge.recordId, relatedIds))) : [];
  const rows = await patentsIn(tx, countries);
  const compared = rows.filter((r) => r.patent.patentRightType !== 'design');
  // 共同用语按整个家族看，同族在别国的各件也算
  const familyIds = [...new Set(compared.map((r) => r.patent.familyId))];
  const members = familyIds.length ? await tx.select({ docId: patentDocuments.docId, familyId: patentDocuments.familyId }).from(patentDocuments).where(inArray(patentDocuments.familyId, familyIds)) : [];
  const familyOf = new Map(members.map((m) => [m.docId, m.familyId]));
  const claimsBy = new Map<string, Awaited<ReturnType<typeof claimsOf>>>();
  const termsBy = new Map<string, Set<string>>();
  for (const c of await claimsOf(tx, members.map((m) => m.docId))) {
    claimsBy.set(c.docId, [...(claimsBy.get(c.docId) ?? []), c]);
    const familyId = familyOf.get(c.docId)!;
    const used = termsBy.get(familyId) ?? new Set();
    for (const t of (c.elements ?? []).flatMap((e) => e.structure_terms)) used.add(t);
    termsBy.set(familyId, used);
  }
  const { structureTerms: terms } = await readVocabulary(tx);
  return {
    structures: structures.map((structure) => {
      const own = relatedTerms(structure.structureTerms!, terms);
      const shares = new Set([...termsBy].filter(([, used]) => [...used].some((t) => own.has(t))).map(([id]) => id));
      return {
        structure,
        related: related.filter((k) => structure.relatedRecords.includes(k.recordId)),
        /** 相关知识中已停用的是哪几类，免得页面写成“未录入” */
        disabledKinds: [...new Set(disabled.filter((k) => structure.relatedRecords.includes(k.recordId)).map((k) => k.kind))],
        results: compared.map(({ patent, right, light, reason, conflict }) => {
          const related = patent.parseState !== 'elements_done' || shares.has(patent.familyId);
          return {
            country: right.country, docId: patent.docId, title: patent.title, textLanguage: patent.textLanguage, effectivePublication: patent.effectivePublication,
            light, reason, conflict: Boolean(conflict), related,
            comparison: light === 'WHITE' || !related ? null : compareStructure(
              { structureTerms: structure.structureTerms!, equivalenceRisk: structure.equivalenceRisk },
              { parseState: patent.parseState, claims: claimsBy.get(patent.docId) ?? [] },
              terms,
            ),
          };
        }),
      };
    }),
    designs: new Set(rows.filter((r) => r.patent.patentRightType === 'design').map((r) => r.patent.docId)).size,
  };
}

/** 从故障现象查到失效模式、涉及的结构和相关专利家族 */
export async function findBySymptom(db: Db, { symptom }: { symptom: string }) {
  return snapshot(db, async (tx) => {
    const { symptomTags } = await readVocabulary(tx);
    if (!symptomTags.length) throw new UserError('还没有登记故障现象，查不了');
    const tag = symptomTags.find((t) => t.id === symptom);
    if (!tag) throw new UserError(`故障现象 ${symptom} 没有登记`);
    const tagged = JSON.stringify([symptom]);
    const failureModes = await knowledgeWhere(tx, sql`${designKnowledge.symptomTags} @> ${tagged}::jsonb`);
    const ids = new Set(failureModes.map((k) => k.recordId));
    const structures = (await knowledgeWhere(tx, eq(designKnowledge.kind, 'structure'))).filter((s) => s.relatedRecords.some((r) => ids.has(r)));
    const families = await tx
      .selectDistinct({ familyId: patentDocuments.familyId, title: patentDocuments.title, assigneeOrAuthor: patentDocuments.assigneeOrAuthor })
      .from(patentDocuments)
      .where(sql`${patentDocuments.symptomTags} @> ${tagged}::jsonb`)
      .orderBy(patentDocuments.familyId);
    return { symptom: tag, failureModes, structures, families };
  });
}
