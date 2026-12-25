import type { StructureTerm } from '@mech-design/shared';
import { eq, isNotNull } from 'drizzle-orm';
import { pendingChanges } from './changes.ts';
import type { Db } from './client.ts';
import { vocabulariesOf } from './portal.ts';
import { patentClaims, patentDocuments } from './schema.ts';
import { snapshot } from './snapshot.ts';

const COMMON = 'common';

/** 各品类的标准用语，以及待处理的候选用语和用到它的权利要求；处理好、等着发布的不再列 */
export async function listTerms(db: Db) {
  return snapshot(db, async (tx) => {
    const domains = (await vocabulariesOf(tx)).map((v) => ({ id: v.domainId, name: v.name, terms: v.structureTerms }));
    const formal = domains.map((d) => ({ ...d, terms: d.terms.filter((t) => !t.candidate) }));
    const handled = (await pendingChanges(tx)).filter((c) => c.kind === 'term').map((c) => c.target);
    const waiting = domains.flatMap((d) => d.terms.filter((t) => t.candidate && !handled.includes(t.id)).map((term) => ({ domain: d, term })));
    const claims = waiting.length
      ? await tx
          .select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, publication: patentDocuments.effectivePublication, elements: patentClaims.elements })
          .from(patentClaims)
          .innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId))
          .where(isNotNull(patentClaims.elements))
          .orderBy(patentClaims.docId, patentClaims.claimNo)
      : [];
    const option = ({ id, name }: StructureTerm) => ({ id, name });
    return {
      candidates: waiting.map(({ domain, term }) => ({
        ...option(term),
        domain: domain.name,
        sources: claims.filter((c) => c.elements!.some((e) => e.structure_terms.includes(term.id))).map(({ elements, ...c }) => ({
          ...c, doubts: elements!.flatMap((e) => (e.term_doubts ?? []).filter((d) => d.term === term.id).map((d) => d.problem)),
        })),
        /** 只能并入同一品类或通用的正式用语 */
        targets: formal.filter((d) => d.id === domain.id || d.id === COMMON).flatMap((d) => d.terms.map(option)),
      })),
      domains: formal.filter((d) => d.terms.length),
    };
  });
}
