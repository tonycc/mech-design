// 手工录入单条设计知识，检查通过后写入 records/ 并立即发布

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, reservedRecordIds, UserError } from '@mech-design/server';
import { type KnowledgeFile, type KnowledgeRecord, type ManualKnowledgeCreate, type Unit, withConfirmedKinds, metricName } from '@mech-design/shared';
import { parse, parseDocument, stringify, type YAMLSeq } from 'yaml';
import { withRecords, writeRecords } from '../commit-records.ts';
import { type Changes, readGood, tryChanges } from '../family-records.ts';
import { COMMON, type Library, readLibrary } from '../library.ts';
import { cleanNumber } from '../patent-number.ts';
import { importLibrary } from '../sync-index.ts';

const packageDir = (domain: string) => (domain === COMMON ? COMMON : `domains/${domain}`);

/** reserved 是待处理的结论预定的编号 */
export function nextRecordId(library: Library, reserved: string[]): string {
  let max = 0;
  for (const id of [...library.knowledge.map((k) => k.record.record_id), ...reserved]) {
    const m = /^DK-MAN-(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `DK-MAN-${String(max + 1).padStart(3, '0')}`;
}

/** 在手工录入的文件末尾加一条 */
export function appendKnowledge(root: string, domain: string, record: KnowledgeRecord): Changes {
  const rel = `${packageDir(domain)}/records/knowledge/manual.yaml`;
  const full = join(root, rel);
  const existing = existsSync(full) ? (parse(readFileSync(full, 'utf8')) as Partial<KnowledgeFile> | null) : null;
  const content = { ...(existing?.references?.length ? { references: existing.references } : {}), knowledge: [...(existing?.knowledge ?? []), record] };
  return new Map([[rel, stringify(content, { lineWidth: 0 })]]);
}

export interface KnowledgeEdit { where: string; recordId: string; /** 为 null 时删去 */ record: KnowledgeRecord | null }
/** 换掉已有的，没有的加在末尾；其余内容和注释保留。没有别的内容时返回 null，表示删去文件 */
export function editKnowledgeFile(source: string, edits: Omit<KnowledgeEdit, 'where'>[]): string | null {
  const doc = parseDocument(source);
  const list = doc.get('knowledge') as YAMLSeq;
  const ids = (doc.toJS() as KnowledgeFile).knowledge.map((k) => k.record_id);
  for (const { recordId, record } of edits) {
    const index = ids.indexOf(recordId);
    if (record && index < 0) {
      list.add(doc.createNode(record));
      ids.push(recordId);
    } else if (record) list.items[index] = doc.createNode(record);
    else {
      list.delete(index);
      ids.splice(index, 1);
    }
  }
  const empty = !list.items.length && !(doc.toJS() as Partial<KnowledgeFile>).references?.length;
  return empty ? null : doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}
export const replaceKnowledge = (root: string, where: string, recordId: string, record: KnowledgeRecord | null): Changes =>
  new Map([[where, editKnowledgeFile(readFileSync(join(root, where), 'utf8'), [{ recordId, record }])]]);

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

/** 手工录入一条设计知识：校验必填项、品类部位、来源编号，写盘校验通过后立即发布 */
export async function createManualKnowledge(
  { db, root }: { db: Db; root: string },
  input: ManualKnowledgeCreate,
): Promise<{ recordId: string; kind: ManualKnowledgeCreate['kind']; source: string }> {
  return withRecords({ db, root }, async (alive) => {
    const library = readGood(root);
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

    const changes = appendKnowledge(root, input.domain, record);
    const errors = tryChanges(root, changes);
    if (errors.length) {
      throw new UserError(`记录校验不通过，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
    }

    await writeRecords({ db, root, alive }, changes);
    try {
      await importLibrary(db, readLibrary(root));
    } catch (e) {
      console.error(e);
      throw new UserError('记录已写入文件，但未能发布到门户。请排除门户日志里的报错后重新启动门户');
    }
    return { recordId, kind: input.kind, source };
  });
}

type zUnit = ReturnType<(typeof Unit)['parse']>;
