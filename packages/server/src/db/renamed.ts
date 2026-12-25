// 专利原来用公开号作编号，查到申请号后换成申请号。报错和本公司查册记的是当时的编号，由这里对应到现在的专利

import { inArray, sql } from 'drizzle-orm';
import { patentDocuments } from './schema.ts';
import type { Tx } from './snapshot.ts';

/** 编号对应到现在的哪些专利：还在用的就是它自己；不在用的，找公开号里有它的，可能没有，也可能不止一件 */
export async function findOwners(tx: Tx, ids: string[]): Promise<Map<string, string[]>> {
  const owners = new Map<string, string[]>();
  if (!ids.length) return owners;
  for (const { docId } of await tx.select({ docId: patentDocuments.docId }).from(patentDocuments).where(inArray(patentDocuments.docId, ids))) owners.set(docId, [docId]);
  const gone = [...new Set(ids)].filter((id) => !owners.has(id));
  if (!gone.length) return owners;
  const rows = await tx.select({ docId: patentDocuments.docId, publications: patentDocuments.publications }).from(patentDocuments).where(sql`${patentDocuments.publications} ?| ${sql.param(gone)}::text[]`).orderBy(patentDocuments.docId);
  for (const id of gone) owners.set(id, rows.filter((r) => r.publications.includes(id)).map((r) => r.docId));
  return owners;
}

/** 换了编号的，旧编号对应到现在的编号；对应到多件的不猜 */
export async function findRenamed(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  return new Map([...(await findOwners(tx, ids))].flatMap(([id, [owner, ...more]]) => (owner && owner !== id && !more.length ? [[id, owner] as const] : [])));
}
