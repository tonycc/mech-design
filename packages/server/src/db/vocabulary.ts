import type { StructureTerm, SymptomTag } from '@mech-design/shared';
import { vocabulary } from './schema.ts';
import type { Tx } from './snapshot.ts';

export interface Terms { structureTerms: StructureTerm[]; symptomTags: SymptomTag[] }
/** 归并以后的标准用语和故障现象，全库一套；还没有记录时为空 */
export async function readVocabulary(tx: Pick<Tx, 'select'>): Promise<Terms> {
  const [row] = await tx.select({ structureTerms: vocabulary.structureTerms, symptomTags: vocabulary.symptomTags }).from(vocabulary);
  return row ?? { structureTerms: [], symptomTags: [] };
}
