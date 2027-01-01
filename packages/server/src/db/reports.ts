// 报告错误：任何人都能报，平台负责人处理

import { type PatentRecord, recordHash, type ReportCreate, type ReportStatus, type ReportTarget } from '@mech-design/shared';
import { and, asc, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { pendingChanges } from './changes.ts';
import { type Db, UserError } from './client.ts';
import { libraryRecords } from './library-schema.ts';
import { type Handler, isDisabled } from './overrides.ts';
import { findRenamed } from './renamed.ts';
import { designKnowledge, errorReports, patentClaims, patentDocuments, patentRights } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

interface Target {
  type: ReportTarget;
  /** 现在的编号，可能与报告时不同 */
  id: string;
  label: string;
  disabled: boolean;
  domainId: string | null;
  /** 看得到的内容一改就变；核对人、核对日期不算内容 */
  hash: string;
  /** 更正设计知识时用；contentHash 是整条记录的校验值 */
  knowledge: Pick<typeof designKnowledge.$inferSelect, 'kind' | 'statement' | 'conditions' | 'value' | 'unit' | 'contentHash'> | null;
}

/** 以查询时的编号为键。逐项列出参与校验的字段：以后加的字段不会让以前的报告都变成“已改过” */
async function findTargets(tx: Tx, ids: string[]): Promise<Map<string, Target>> {
  const found = new Map<string, Target>();
  if (!ids.length) return found;
  for (const k of await tx.select({ ...getTableColumns(designKnowledge), disabled: isDisabled }).from(designKnowledge).where(inArray(designKnowledge.recordId, ids))) {
    const { kind, statement, conditions, value, unit, contentHash } = k;
    found.set(k.recordId, {
      type: kind === 'structure' ? 'structure' : 'knowledge',
      id: k.recordId,
      label: statement,
      disabled: k.disabled,
      domainId: k.domainId,
      hash: recordHash([
        kind, statement, k.literalCheck, k.subArchitecture, k.appliesTo, k.metric, value, unit, k.severity, k.requiredMeasure, k.symptomTags,
        k.structureTerms, k.equivalenceRisk, k.relatedRecords, k.sources, k.citedReferences, conditions, k.credibility,
      ]),
      knowledge: kind === 'structure' ? null : { kind, statement, conditions, value, unit, contentHash },
    });
  }
  const others = ids.filter((id) => !found.has(id));
  const renamed = await findRenamed(tx, others);
  const patents = await tx
    .select({
      docId: patentDocuments.docId, familyId: patentDocuments.familyId, title: patentDocuments.title, publication: patentDocuments.effectivePublication,
      content: {
        assignee: patentDocuments.assigneeOrAuthor, publications: patentDocuments.publications, type: patentDocuments.patentRightType, parseState: patentDocuments.parseState,
        slots: patentDocuments.domainSlots, symptoms: patentDocuments.symptomTags, scopeVsUs: patentDocuments.scopeVsUs, description: sql<string>`md5(${patentDocuments.description})`,
      },
    })
    .from(patentDocuments)
    .where(inArray(patentDocuments.docId, others.map((id) => renamed.get(id) ?? id)));
  if (!patents.length) return found;
  const docIds = patents.map((p) => p.docId);
  const rights = await tx.select().from(patentRights).where(inArray(patentRights.docId, docIds)).orderBy(asc(patentRights.docId), asc(patentRights.country));
  const claims = await tx
    .select({ docId: patentClaims.docId, no: patentClaims.claimNo, kind: patentClaims.kind, hash: patentClaims.contentHash, elements: patentClaims.elements, note: patentClaims.scopeDifferenceNote })
    .from(patentClaims)
    .where(inArray(patentClaims.docId, docIds))
    .orderBy(asc(patentClaims.docId), asc(patentClaims.claimNo));
  const members = await tx.select({ familyId: patentDocuments.familyId, slots: patentDocuments.domainSlots }).from(patentDocuments).where(inArray(patentDocuments.familyId, patents.map((p) => p.familyId)));
  // 报告以后才自动归并的用语不算改过，照记录里原来的编号算
  const records = await tx.select({ id: libraryRecords.id, content: libraryRecords.content }).from(libraryRecords).where(and(eq(libraryRecords.kind, 'patent'), inArray(libraryRecords.id, docIds)));
  const written = new Map(records.flatMap((r) => (r.content as PatentRecord).independent_claims.map((c) => [`${r.id}#${c.claim_no}`, c.elements.map((e) => e.structure_terms)] as const)));
  const domains = (slots: Record<string, string[]>) => Object.keys(slots).filter((d) => slots[d]!.length).sort();
  for (const p of patents) {
    const target: Target = {
      type: 'patent',
      id: p.docId,
      disabled: false,
      label: `${p.publication} ${p.title}`,
      // 部位可以只标在同族的另一件上
      domainId: domains(p.content.slots)[0] ?? members.filter((m) => m.familyId === p.familyId).flatMap((m) => domains(m.slots)).sort()[0] ?? null,
      hash: recordHash([
        p.title, p.publication, p.content,
        rights.filter((r) => r.docId === p.docId).map((r) => [r.country, r.publicSourceStatus, r.officialRegisterVerified, r.statusLight, r.estExpiry, r.note]),
        // 权利要求的校验值不含标准用语，用语标错正是要报告的
        claims.filter((c) => c.docId === p.docId).map((c) => [c.no, c.kind, c.hash, c.note, c.elements && (written.get(`${c.docId}#${c.no}`) ?? c.elements.map((e) => e.structure_terms))]),
      ]),
      knowledge: null,
    };
    for (const id of others) if ((renamed.get(id) ?? id) === p.docId) found.set(id, target);
  }
  return found;
}

/** 报告一条内容的错误；没有这条内容时返回 null。via 是 Agent 所用令牌的名称：Agent 看不到已停用的内容，也不能报；同一个人重复提交同样的话，只算一条 */
export async function createReport(db: Db, { targetId, description }: ReportCreate, { by, on }: Handler, via?: string) {
  return db.transaction(async (tx) => {
    // 工具等不到回应会重发，两次同时到时排队，免得各写一条。只有锁表不先取快照，后到的才看得见先到的
    if (via !== undefined) await tx.execute(sql`lock table ${errorReports} in share row exclusive mode`);
    const target = (await findTargets(tx, [targetId])).get(targetId);
    if (!target || (via !== undefined && target.disabled)) return null;
    if (via !== undefined) {
      const said = await tx.select({ id: errorReports.id, targetId: errorReports.targetId }).from(errorReports)
        .where(and(eq(errorReports.description, description), eq(errorReports.reportedBy, by), eq(errorReports.status, 'open')));
      // 专利换过编号的，以前的报错记的是旧编号
      const renamed = await findRenamed(tx, said.map((x) => x.targetId));
      const same = said.find((x) => x.targetId === target.id || renamed.get(x.targetId) === target.id);
      if (same) return { id: same.id };
    }
    const [added] = await tx.insert(errorReports).values({
      targetType: target.type, targetId: target.id, targetHash: target.hash, domainId: target.domainId, description, reportedBy: by, reportedOn: on, reportedVia: via ?? null, status: 'open',
    }).returning({ id: errorReports.id });
    return added!;
  }, { isolationLevel: 'repeatable read' });
}

const shown = {
  id: errorReports.id, targetId: errorReports.targetId, description: errorReports.description, reportedBy: errorReports.reportedBy, reportedOn: errorReports.reportedOn,
  status: errorReports.status, resolutionNote: errorReports.resolutionNote, resolvedBy: errorReports.resolvedBy, resolvedOn: errorReports.resolvedOn,
};
/** 已转去修改记录、但内容还是报告时那样的：错误还在，仍要提示 */
async function unchanged(tx: Tx): Promise<Set<number>> {
  const rows = await tx.select({ id: errorReports.id, targetId: errorReports.targetId, hash: errorReports.targetHash }).from(errorReports).where(eq(errorReports.status, 'transferred'));
  const targets = await findTargets(tx, [...new Set(rows.map((r) => r.targetId))]);
  return new Set(rows.filter((r) => targets.get(r.targetId)?.hash === r.hash).map((r) => r.id));
}
const isWaiting = (r: { id: number; status: ReportStatus }, waiting: Set<number>) => r.status === 'open' || r.status === 'corrected_pending' || waiting.has(r.id);

/** 全部报告，显示在各条内容旁边；新的在前。unresolved 是还没有处理完的 */
export const listReports = (db: Db) =>
  snapshot(db, async (tx) => {
    const rows = await tx.select({ ...shown, targetType: errorReports.targetType }).from(errorReports).orderBy(desc(errorReports.id));
    const renamed = await findRenamed(tx, [...new Set(rows.filter((r) => r.targetType === 'patent').map((r) => r.targetId))]);
    const waiting = await unchanged(tx);
    return rows.map(({ targetType, ...r }) => ({ ...r, unresolved: isWaiting(r, waiting), targetId: (targetType === 'patent' && renamed.get(r.targetId)) || r.targetId }));
  });

/** 还没有处理完的报错，更正后还没有发布的、转去修改记录后内容还没有改的也算；以内容现在的编号为键，新的在前。不带报错人 */
export async function openReports(tx: Tx): Promise<Map<string, { description: string; reported_on: string }[]>> {
  const waiting = await unchanged(tx);
  const rows = (await tx.select({ report: { id: errorReports.id, status: errorReports.status }, type: errorReports.targetType, id: errorReports.targetId, description: errorReports.description, reported_on: errorReports.reportedOn })
    .from(errorReports).where(inArray(errorReports.status, ['open', 'corrected_pending', 'transferred'])).orderBy(desc(errorReports.id))).filter((r) => isWaiting(r.report, waiting));
  const renamed = await findRenamed(tx, [...new Set(rows.filter((r) => r.type === 'patent').map((r) => r.id))]);
  const found = new Map<string, { description: string; reported_on: string }[]>();
  for (const { type, id, report: _, ...r } of rows) {
    const now = (type === 'patent' && renamed.get(id)) || id;
    found.set(now, [...(found.get(now) ?? []), r]);
  }
  return found;
}

/** “处理报错”页：待处理的在前，附上内容现在的样子。target 为 null 表示内容已经移除。collection 为 true 时另附待发布的更正 */
export const listReportsToHandle = (db: Db, collection = false) =>
  snapshot(db, async (tx) => {
    const rows = await tx.select({ ...shown, reportedVia: errorReports.reportedVia, targetType: errorReports.targetType, domainId: errorReports.domainId, targetHash: errorReports.targetHash }).from(errorReports).orderBy(desc(sql`${errorReports.status} = 'open'`), desc(errorReports.id));
    const targets = await findTargets(tx, [...new Set(rows.map((r) => r.targetId))]);
    const corrections = collection ? (await pendingChanges(tx)).filter((c) => c.kind === 'correction') : [];
    return rows.map(({ targetHash, ...r }) => {
      const target = targets.get(r.targetId);
      const pending = corrections.find((c) => c.target === target?.id)?.payload;
      return {
        ...r,
        targetId: target?.id ?? r.targetId,
        /** 已转去修改记录，内容还没有改 */
        unchanged: r.status === 'transferred' && target?.hash === targetHash,
        /** 报告之后内容又改过 */
        changed: r.status === 'open' && target !== undefined && target.hash !== targetHash,
        target: target ? { label: target.label, disabled: target.disabled, knowledge: target.knowledge, /** 待发布的更正，再改时以它为准 */ pending: pending && target.knowledge ? { statement: pending.statement ?? target.knowledge.statement, conditions: pending.conditions ?? target.knowledge.conditions, contentHash: pending.hash } : null } : null,
      };
    });
  });

const handled = (by: string | null) => Object.assign(new UserError(`这条报错已由${by}处理，请刷新页面`), { statusCode: 409 });

/** 取一条待处理的报告；没有时返回 null，已处理的报错 */
export async function getOpenReport(db: Db, id: number) {
  const [report] = await db.select().from(errorReports).where(eq(errorReports.id, id));
  if (report && report.status !== 'open') throw handled(report.resolvedBy);
  return report ?? null;
}

/** 记下处理结果。again 为真时，改的是已转去修改记录的那条：后来发现不是错误。两个人同时处理同一条时，后一个报错；没有这条时返回 null */
export async function closeReport(db: Db | Tx, id: number, status: Exclude<ReportStatus, 'open'>, note: string, { by, on }: Handler, again = false) {
  const { rowCount } = await db.update(errorReports).set({ status, resolutionNote: note, resolvedBy: by, resolvedOn: on }).where(and(eq(errorReports.id, id), eq(errorReports.status, again ? 'transferred' : 'open')));
  if (rowCount) return {};
  const [report] = await db.select({ by: errorReports.resolvedBy }).from(errorReports).where(eq(errorReports.id, id));
  if (report) throw handled(report.by);
  return null;
}
