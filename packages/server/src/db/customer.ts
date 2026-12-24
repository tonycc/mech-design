import type { CustomerCheckInput } from '@mech-design/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { customerRegisterChecks, patentRights } from './schema.ts';

/** 与法律状态按“专利 × 国家”对上的客户查册，用于 left join */
export const customerCheckOn = and(eq(customerRegisterChecks.docId, patentRights.docId), eq(customerRegisterChecks.country, patentRights.country));

/** 只把灯号交给叠加规则；登记簿、编号和备注只在专利页列出 */
export const customerLight = (statusLight: (typeof customerRegisterChecks.$inferSelect)['statusLight'] | null) => (statusLight ? { statusLight } : null);

/** 登记或修改本公司查册，保存后立即生效。该件在该国没有法律状态时返回 null */
export async function saveCustomerCheck(db: Db, docId: string, country: string, input: CustomerCheckInput) {
  return db.transaction(async (tx) => {
    const [right] = await tx.select({ docId: patentRights.docId }).from(patentRights).where(and(eq(patentRights.docId, docId), eq(patentRights.country, country)));
    if (!right) return null;
    const [saved] = await tx
      .insert(customerRegisterChecks)
      .values({ docId, country, ...input })
      .onConflictDoUpdate({ target: [customerRegisterChecks.docId, customerRegisterChecks.country], set: { ...input, updatedAt: sql`now()` } })
      .returning();
    return saved!;
  });
}

/** 撤销本公司查册；原来没有登记的返回 null */
export async function deleteCustomerCheck(db: Db, docId: string, country: string) {
  const [removed] = await db
    .delete(customerRegisterChecks)
    .where(and(eq(customerRegisterChecks.docId, docId), eq(customerRegisterChecks.country, country)))
    .returning({ docId: customerRegisterChecks.docId });
  return removed ? {} : null;
}
