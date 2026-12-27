// 本地停用设计知识：只影响本客户，保存后立即生效，不写进 records/

import { and, eq, ne, not, type SQL, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { designKnowledge, domainOverrides, patentDocuments } from './schema.ts';

/** 对应到停用记录，用于 left join。后来改成结构方案的不算停用：结构方案不能停用，页面上也没有地方恢复 */
export const disabledOn = and(ne(designKnowledge.kind, 'structure'), eq(domainOverrides.kind, 'knowledge_disabled'), eq(domainOverrides.targetId, designKnowledge.recordId));

/** 这条知识是否已停用 */
export const isDisabled = sql<boolean>`exists (select 1 from ${domainOverrides} where ${disabledOn})`;
/** 凡是查询设计知识的地方都要带上它 */
export const inUse: SQL = not(isDisabled);

/** 停用的全部编号，包括知识库里已经删掉的：过期的页面正文可能还写着它 */
export async function disabledIds(db: Pick<Db, 'select'>): Promise<Set<string>> {
  const rows = await db.select({ id: domainOverrides.targetId, record: designKnowledge.recordId, kind: designKnowledge.kind }).from(domainOverrides)
    .leftJoin(designKnowledge, eq(designKnowledge.recordId, domainOverrides.targetId)).where(eq(domainOverrides.kind, 'knowledge_disabled'));
  return new Set(rows.filter((r) => r.kind !== 'structure').map((r) => r.id));
}

export const isKnowledgeDisabled = async (db: Pick<Db, '$count'>, recordId: string) => (await db.$count(designKnowledge, and(eq(designKnowledge.recordId, recordId), isDisabled))) > 0;

/** 谁在哪天做的；取自登录会话和服务端日期，不接受页面传来的 */
export interface Handler {
  by: string;
  on: string;
}

/** 停用或恢复一条设计知识；没有这条时返回 null。重复停用的，保留第一次的人和日期 */
export async function setKnowledgeEnabled(db: Db, recordId: string, enabled: boolean, { by, on }: Handler) {
  return db.transaction(async (tx) => {
    const [record] = await tx.select({ kind: designKnowledge.kind, domainId: designKnowledge.domainId }).from(designKnowledge).where(eq(designKnowledge.recordId, recordId));
    if (enabled) {
      // 知识库里已经没有的，也能恢复
      const { rowCount } = await tx.delete(domainOverrides).where(and(eq(domainOverrides.kind, 'knowledge_disabled'), eq(domainOverrides.targetId, recordId)));
      return record || rowCount ? {} : null;
    }
    if (!record) {
      if (await tx.$count(patentDocuments, eq(patentDocuments.docId, recordId))) throw new UserError('专利不能停用，有错误请报告');
      return null;
    }
    // 停用后部位页会少一行风险对照，看不出还有哪些专利
    if (record.kind === 'structure') throw new UserError('结构方案不能停用，有错误请报告');
    await tx.insert(domainOverrides).values({ kind: 'knowledge_disabled', targetId: recordId, domainId: record.domainId, setBy: by, setOn: on }).onConflictDoNothing();
    return {};
  });
}
