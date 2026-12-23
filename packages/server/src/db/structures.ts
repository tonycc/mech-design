import { compareStructure } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { checkCountries, findGaps } from './coverage.ts';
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
const knowledgeWhere = (tx: Tx, where: SQL | undefined) => tx.select(fields).from(designKnowledge).where(where).orderBy(designKnowledge.recordId);

/**
 * 一个部位的各种结构，对照所选国家的专利逐件给出结果。结果由程序现算，不存库。
 * 白灯专利也列出，但不比对，comparison 为 null；外观设计不比对，只给件数。
 * uncovered 不为空时，没有查到专利不代表没有风险。
 */
export async function findStructures(db: Db, { domain, slot, countries, on }: StructureQuery) {
  if (!countries.length) throw new Error('请先选择生产地或销售地');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const structures = await knowledgeWhere(
      tx,
      and(eq(designKnowledge.kind, 'structure'), eq(designKnowledge.domainId, domain), sql`${designKnowledge.appliesTo} @> ${JSON.stringify({ component_slots: [slot] })}::jsonb`),
    );
    const relatedIds = [...new Set(structures.flatMap((s) => s.relatedRecords))];
    const related = relatedIds.length ? await knowledgeWhere(tx, inArray(designKnowledge.recordId, relatedIds)) : [];
    const rows = await patentsInSlots(tx, { domain, slots: [slot], countries });
    const patents = rows.filter((r) => r.patent.patentRightType !== 'design');
    const claims = await claimsOf(tx, patents.map((r) => r.patent.docId));
    return {
      structures: structures.map((structure) => ({
        structure,
        related: related.filter((k) => structure.relatedRecords.includes(k.recordId)),
        results: patents.map(({ patent, right, light, reason }) => ({
          country: right.country,
          docId: patent.docId,
          effectivePublication: patent.effectivePublication,
          light,
          reason,
          comparison:
            light === 'WHITE'
              ? null
              : compareStructure(
                  { structureTerms: structure.structureTerms!, equivalenceRisk: structure.equivalenceRisk },
                  { parseState: patent.parseState, claims: claims.filter((c) => c.docId === patent.docId) },
                ),
        })),
      })),
      designs: new Set(rows.filter((r) => r.patent.patentRightType === 'design').map((r) => r.patent.docId)).size,
      uncovered: (await findGaps(tx, [{ domain, slots: [slot] }], countries, on)).map(({ country }) => country),
    };
  });
}

/** 从故障现象查到失效模式、涉及的结构和相关专利家族 */
export async function findBySymptom(db: Db, symptom: string) {
  return snapshot(db, async (tx) => {
    const known = await tx.select({ tags: domainVocabularies.symptomTags }).from(domainVocabularies);
    const tag = known.flatMap((v) => v.tags).find((t) => t.id === symptom);
    if (!tag) throw new Error(`故障现象 ${symptom} 没有登记`);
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
