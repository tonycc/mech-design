import { type ChangeOf, explainLight } from '@mech-design/shared';
import { asc, eq, ne } from 'drizzle-orm';
import { pendingChanges } from './changes.ts';
import type { Db } from './client.ts';
import { patentDocuments, patentRights } from './schema.ts';
import { snapshot } from './snapshot.ts';

/** “官方查册”页：各件专利在各国的法律状态、已有的查册和待发布的登记。灯号是知识库自己的，不含本公司查册；外观设计不筛查，不列 */
export const listRegister = (db: Db) =>
  snapshot(db, async (tx) => {
    const rows = await tx
      .select({ right: patentRights, publication: patentDocuments.effectivePublication, publications: patentDocuments.publications, parseState: patentDocuments.parseState })
      .from(patentRights)
      .innerJoin(patentDocuments, eq(patentDocuments.docId, patentRights.docId))
      .where(ne(patentDocuments.patentRightType, 'design'))
      .orderBy(asc(patentDocuments.familyId), asc(patentRights.docId), asc(patentRights.country));
    const pending = (await pendingChanges(tx)).filter((c) => c.kind === 'register') as ChangeOf<'register'>[];
    return rows.map(({ right: r, publication, publications, parseState }) => {
      const change = pending.find((c) => c.payload.docId === r.docId && r.country in c.payload.bases);
      return {
        docId: r.docId, publication, publications, country: r.country, status: r.publicSourceStatus, ...explainLight({ parseState }, r),
        check: r.officialRegisterVerified ? { registerName: r.registerName, queryRef: r.queryRef, by: r.checkedBy, on: r.checkedOn } : null,
        pending: change ? { result: change.payload.result, registerName: change.payload.registerName, queryRef: change.payload.queryRef, by: change.by, on: change.on } : null,
      };
    });
  });
