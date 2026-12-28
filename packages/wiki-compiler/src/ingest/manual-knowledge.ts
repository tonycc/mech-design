// 手工录入单条设计知识，检查通过后写入并立即生效

import { type Db, type Handler, reservedRecordIds, UserError } from '@mech-design/server';
import { type KnowledgeRecord, type ManualKnowledgeCreate, type Unit, withConfirmedKinds, metricName } from '@mech-design/shared';
import { listErrors, tryChanges } from '../build-library.ts';
import { commitRecords, loadGood, withRecords } from '../commit-records.ts';
import { setKnowledge } from '../correct-knowledge.ts';
import { COMMON, type Library } from '../library.ts';
import { cleanNumber } from '../patent-number.ts';

/** reserved 是待处理的结论预定的编号 */
export function nextRecordId(library: Library, reserved: string[]): string {
  let max = 0;
  for (const id of [...library.knowledge.map((k) => k.record.record_id), ...reserved]) {
    const m = /^DK-MAN-(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `DK-MAN-${String(max + 1).padStart(3, '0')}`;
}

/** 解析并校验手工录入的来源编号与位置 */
function resolveSource(library: Library, rawRef: string, rawAnchor: string | undefined): string {
  const ref = rawRef.trim();
  const anchor = (rawAnchor ?? '').trim();

  // 先查非专利出处（如 REF-001）
  const reference = library.references.find((r) => r.record.ref_id === ref || r.record.ref_id === ref.toUpperCase());
  if (reference) {
    if (!anchor) throw new UserError('来源是已上传文件或文献时，必须填写页码或章节');
    return `${reference.record.ref_id}#${anchor}`;
  }

  // 再查已入库专利（支持 doc_id 或任一公开号）
  const upper = ref.toUpperCase();
  const compact = cleanNumber(ref);
  const patent = library.families
    .flatMap((f) => f.patents)
    .find(
      ({ record }) =>
        record.doc_id === ref ||
        record.doc_id.toUpperCase() === upper ||
        record.publications.some((p) => p === upper || (compact !== undefined && p === compact)),
    );
  if (!patent) {
    throw new UserError(`来源编号“${ref}”不存在，请填写已入库的专利号或已上传文件的编号`);
  }

  if (!anchor || anchor === 'description') {
    if (!patent.text.description) throw new UserError(`专利 ${patent.record.effective_publication} 没有说明书，请填写权利要求号`);
    return `${patent.record.doc_id}#description`;
  }
  if (!/^\d+$/.test(anchor)) throw new UserError('引用专利时，位置请填写权利要求号（数字），引用说明书请留空');
  const claim = withConfirmedKinds(patent.record, patent.text).claims.find((c) => String(c.claim_no) === anchor && c.kind !== 'deleted');
  if (!claim) throw new UserError(`专利 ${patent.record.effective_publication} 没有权利要求 ${anchor}`);
  return `${patent.record.doc_id}#${anchor}`;
}

/** 手工录入一条设计知识：校验必填项、品类部位、来源编号，检查通过后立即生效 */
export async function createManualKnowledge(
  { db, root }: { db: Db; root: string },
  input: ManualKnowledgeCreate,
  { by }: Handler,
): Promise<{ recordId: string; kind: ManualKnowledgeCreate['kind']; source: string }> {
  return withRecords(db, async (alive) => {
    const library = await loadGood({ db, root });
    const vocabulary = library.vocabularies.get(input.domain);
    if (!vocabulary) throw new UserError(`没有品类 ${input.domain}`);

    const slot = input.slot?.trim() || undefined;
    if (slot) {
      if (input.domain === COMMON) throw new UserError('通用知识不能指定具体品类的部位');
      if (!vocabulary.slots.has(slot)) throw new UserError(`品类“${vocabulary.name}”没有部位 ${slot}`);
    } else if (input.kind === 'failure_mode') {
      throw new UserError('失效模式必须选择部位');
    }

    const source = resolveSource(library, input.sourceRef, input.sourceAnchor);
    const recordId = nextRecordId(library, await reservedRecordIds(db));
    const hasValue = input.value !== undefined && input.value !== null;

    const record: KnowledgeRecord = {
      record_id: recordId,
      kind: input.kind,
      statement: input.statement,
      ...(slot ? { applies_to: { component_slots: [slot], architectures: [] } } : {}),
      ...(hasValue ? { metric: metricName(input.metric!, input.unit), value: input.value!, unit: input.unit! as zUnit } : {}),
      ...(input.kind === 'failure_mode' ? { severity: input.severity ?? null, required_measure: input.requiredMeasure! } : {}),
      symptom_tags: [],
      related_records: [],
      sources: [source],
      conditions: input.conditions,
      credibility: '手工录入',
      reviewed_by: null,
    };

    const changes = setKnowledge(library, input.domain, record);
    const errors = tryChanges(library, changes);
    if (errors.length) throw new UserError(`记录校验不通过，没有保存：\n${listErrors(errors)}`);
    await commitRecords({ db, root, alive }, library, changes, { action: '手工录入', by, words: { action: '保存', untouched: '记录没有改动' } });
    return { recordId, kind: input.kind, source };
  });
}

type zUnit = ReturnType<(typeof Unit)['parse']>;
