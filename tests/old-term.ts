import { type Db, collectionSchema, UserError } from '@mech-design/server';
import { type PatentRecord, recordHash, type StructureTerm } from '@mech-design/shared';
import { loadLibrary } from '@mech-design/wiki-compiler';

/** 以前可以在页面上处理候选用语，这里造一条那时提出、还没有发布的改动 */
export async function oldTermChange({ db, root }: { db: Db; root: string }, id: string, into: string | null, { by, on }: { by: string; on: string }): Promise<void> {
  const library = await loadLibrary({ db, root });
  const terms = new Map<string, StructureTerm>([...library.vocabularies.values()].flatMap((v) => v.terms).map((t) => [t.id, t]));
  const term = terms.get(id)!;
  const target = into ? terms.get(into) : undefined;
  const records: PatentRecord[] = library.families.flatMap((f) => f.patents.map((p) => p.record));
  const doubts = records.flatMap((r) => r.independent_claims.flatMap((c) => c.elements.flatMap((e) => (e.term_doubts ?? []).filter((d) => d.term === id).map((d) => `${r.doc_id} ${e.id} ${d.problem}`))));
  const { rowCount } = await db.insert(collectionSchema.recordChanges).values({
    kind: 'term', target: id, title: term.name, payload: { into: target ? { id: target.id, name: target.name } : null, doubts },
    baseHash: recordHash([term, target ? [target.id, target.kind, target.name, target.includes] : null]), proposedBy: by, proposedOn: on,
  }).onConflictDoNothing();
  if (!rowCount) throw new UserError('已经处理过');
}
