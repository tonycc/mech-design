// “品类与部位”页的清单，以及采集库里还有哪些内容在用某个品类或部位

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { ingestJobs, labelFailures, recordChanges, reviewItems, scannedTerms, termVerdicts, unplacedFamilies, uploadedFiles } from './collection-schema.ts';
import { vocabulariesOf } from './portal.ts';
import { designKnowledge, patentCoverage, patentDocuments } from './schema.ts';
import { snapshot } from './snapshot.ts';

const COMMON = 'common';
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 已有哪些内容；没有的返回 undefined */
const contentText = (families: number, knowledge: number, coverage: number): string | undefined => {
  const parts = [families && `${families} 个专利家族`, knowledge && `${knowledge} 条设计知识`, coverage && `${coverage} 条采集记录`].filter(Boolean);
  return parts.length ? `已有 ${parts.join('、')}` : undefined;
};

/** 各品类的部位和已有内容的数量，已停用的设计知识也算。removable 只看这些数量，不能删的在 kept 写明原因；删除时另查还没有做完的任务等 */
export const listDomains = (db: Db) =>
  snapshot(db, async (tx) => {
    const patents = await tx.select({ familyId: patentDocuments.familyId, slots: patentDocuments.domainSlots }).from(patentDocuments);
    const knowledge = await tx.select({ domainId: designKnowledge.domainId, appliesTo: designKnowledge.appliesTo }).from(designKnowledge);
    const coverage = await tx.select({ domainId: patentCoverage.domainId, slot: patentCoverage.componentSlot }).from(patentCoverage);
    return (await vocabulariesOf(tx)).filter((v) => v.domainId !== COMMON).map((v) => {
      const familiesOf = (slot?: string) => new Set(patents.filter((p) => (slot ? p.slots[v.domainId]?.includes(slot) : p.slots[v.domainId]?.length)).map((p) => p.familyId)).size;
      const covered = coverage.filter((c) => c.domainId === v.domainId);
      const slots = v.componentSlots.map((id) => {
        const families = familiesOf(id);
        // 通用知识也可以写明部位
        const count = knowledge.filter((k) => (k.domainId === v.domainId || k.domainId === COMMON) && k.appliesTo?.component_slots.includes(id)).length;
        const kept = contentText(families, count, covered.filter((c) => c.slot === id).length) ?? (v.componentSlots.length < 2 ? '每个品类至少要有一个部位' : undefined);
        return { id, name: v.slotNames[id] ?? id, families, knowledge: count, removable: !kept, ...(kept ? { kept } : {}) };
      });
      const kept = contentText(familiesOf(), knowledge.filter((k) => k.domainId === v.domainId).length, covered.length);
      return { id: v.domainId, name: v.name, slots, terms: v.structureTerms.length, removable: !kept, ...(kept ? { kept } : {}) };
    });
  });

/** 上传和导入清单不占抓取锁，用它与删除错开：排任务的占共用的，拿到后须重新确认品类和部位还在；删除的占独用的。随事务结束放开 */
export const lockDomains = (tx: Tx, mode: 'using' | 'removing') => tx.execute(sql`select ${sql.raw(mode === 'using' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock')}(hashtext('mech-design:domains'))`);

/** 采集库里还有内容在用这个品类或部位时，返回不能删除的原因 */
export async function domainInUse(tx: Tx, domain: string, slot: string | null): Promise<string | undefined> {
  const jobs = await tx.select({ kind: ingestJobs.kind, request: ingestJobs.request, place: ingestJobs.place, state: ingestJobs.state }).from(ingestJobs).where(inArray(ingestJobs.state, ['queued', 'running', 'failed']));
  // 正在做的可能随时写入，不逐个分辨与它有没有关系。排队补抓 PDF 的不写记录，数据源停用时会一直排着，不算
  if (jobs.some((j) => j.state === 'running' || (j.state === 'queued' && j.kind !== 'pdf'))) return '还有任务没有做完，请等它们结束后再删除';
  if (jobs.some((j) => (j.place.domain === domain && (slot === null || j.place.slots?.includes(slot))) || (slot === null && (j.kind === 'label' || j.kind === 'merge') && j.request === domain))) return '有失败的任务指定了它，请先重试或关闭它，待办里列着';
  const drafts = await tx.select({ draft: reviewItems.draft }).from(reviewItems).where(isNull(reviewItems.action));
  if (drafts.some(({ draft }) => draft && (slot === null ? draft.domain === domain : [domain, COMMON].includes(draft.domain) && draft.record.applies_to?.component_slots?.includes(slot)))) return '有待处理的结论写着它，请先在“待处理”页处理';
  const coverage = await tx.select({ target: recordChanges.target }).from(recordChanges).where(and(eq(recordChanges.kind, 'coverage'), isNull(recordChanges.version)));
  if (coverage.some(({ target }) => target.startsWith(slot === null ? `${domain}/` : `${domain}/${slot}/`))) return '有待发布的采集记录，请先在“发布更新”页发布或撤回';
  if (slot !== null) return undefined;
  if (await tx.$count(unplacedFamilies, eq(unplacedFamilies.domainId, domain))) return '有专利家族等着选部位，请先在“待处理”页处理';
  if (await tx.$count(uploadedFiles, eq(uploadedFiles.domainId, domain))) return '已有上传的文件或登记的出处';
  return undefined;
}

/** 删除以后，不再留着没有标成的原因，和归并零件名称时判断过的结果 */
export async function forgetLabels(tx: Tx, domain: string, slot: string | null): Promise<void> {
  if (slot === null) for (const table of [termVerdicts, scannedTerms]) await tx.delete(table).where(eq(table.domainId, domain));
  const rows = await tx.select().from(labelFailures).where(eq(labelFailures.domainId, domain));
  for (const { familyId, slots } of rows) {
    const left = slot === null ? [] : slots.filter((s) => s !== slot);
    const row = and(eq(labelFailures.domainId, domain), eq(labelFailures.familyId, familyId));
    if (!left.length) await tx.delete(labelFailures).where(row);
    else if (left.length < slots.length) await tx.update(labelFailures).set({ slots: left }).where(row);
  }
}
