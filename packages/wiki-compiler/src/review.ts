// 人工处理：标为已核对、退回重拆、确认权利要求类型、修改单条结论。改动写入 records/ 并发布，处理人和日期另记一行

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  clearProblem, closeConclusion, type Db, type Handler, logHandled, markUnpublished, openConclusion, requestJob, UserError, withFetchLock,
} from '@mech-design/server';
import { claimContentHash, claimsHash, type ConclusionEdit, type ConfirmKinds, describeError, KnowledgeRecord, type PatentRecord, patentVersion, requiresApproval, withConfirmedKinds } from '@mech-design/shared';
import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from 'yaml';
import { type Changes, countClaims, readGood, rewrite, tryChanges, write } from './family-records.ts';
import { appendKnowledge, nextRecordId } from './ingest/manual-knowledge.ts';
import { type Library, type PatentFile, readLibrary } from './library.ts';
import { isWaiting } from './split-family.ts';
import { currentHash, importLibrary } from './sync-index.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export interface ReviewOptions { db: Db; root: string; /** 有后台程序在运行任务；没有时不能重新拆解和抓取 */ runsJobs: boolean }
interface Plan { changes: Changes; /** 与改动记录同成同败：记下处理人，排上任务 */ settle: (tx: Tx) => Promise<unknown> }

const KIND_NAME = { independent: '独立', dependent: '从属', cross_reference: '引用其他主题', deleted: '已删除' };
const CHANGED = '内容已经变了，请刷新页面，看过现在的内容再处理';

/** 占着锁改记录：全部合格才写入，写入后立即发布。plan 返回 null 表示没有这一条，返回 'changed' 表示页面上看到的不是现在的内容 */
async function change({ db, root, runsJobs }: ReviewOptions, plan: (library: Library) => Promise<Plan | null | 'changed'>): Promise<Record<string, never> | null> {
  return withFetchLock(db, async (alive) => {
    const publish = async () => {
      await importLibrary(db, readLibrary(root));
      await clearProblem(db, 'publish');
    };
    const planned = await plan(readGood(root));
    if (planned === null) return null;
    if (planned === 'changed') {
      // 记录可能改过却没有发布，这样刷新后看到的就是现在的内容
      await publish();
      throw new UserError(CHANGED);
    }
    const { changes, settle } = planned;
    const errors = changes.size ? tryChanges(root, changes) : [];
    if (errors.length) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
    const before: Changes = new Map([...changes.keys()].map((file) => [file, existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null]));
    let written = false;
    try {
      await db.transaction(async (tx) => {
        await settle(tx);
        // 万一没有发布成，由后台补上
        await markUnpublished(tx);
        alive();
        write(root, changes);
        written = true;
      });
    } catch (e) {
      if (written) write(root, before);
      throw e;
    }
    try {
      await publish();
    } catch (e) {
      console.error(e);
      throw new UserError(`记录已改好，但没有发布。${runsJobs ? '后台会自动补上；一直没有更新的，请' : '请'}排除启动门户的窗口里的报错，再运行 pnpm records:import`);
    }
    return {};
  });
}

function findPatent(library: Library, docId: string): PatentFile | undefined {
  return library.families.flatMap((f) => f.patents).find((p) => p.record.doc_id === docId);
}
/** 与专利页用同一种算法，见 getPatent */
function versionOf({ record, text }: PatentFile): string {
  const elements = new Map(record.independent_claims.map((c) => [c.claim_no, c.elements]));
  return patentVersion(
    { effectivePublication: record.effective_publication, parseState: record.parse_state, splitProblem: record.split_problem ?? null },
    withConfirmedKinds(record, text).claims.map((c) => ({ claimNo: c.claim_no, kind: c.kind, contentHash: claimContentHash(c.text, elements.get(c.claim_no) ?? null) })).sort((a, b) => a.claimNo - b.claimNo),
  );
}
const titleOf = (library: Library, { record }: PatentFile) => `${record.effective_publication} ${library.families.find((f) => f.record.family_id === record.family_id)!.record.title}`;
const fileChange = (root: string, { where, record }: PatentFile, next: PatentRecord): Changes => {
  const content = rewrite(join(root, where), record, next);
  return content === readFileSync(join(root, where), 'utf8') ? new Map() : new Map([[where, content]]);
};

/** 去掉核对，等着重新拆解；上一次的要件留着对照 */
function outdate(record: PatentRecord): PatentRecord {
  const { reviewed_by: _by, reviewed_on: _on, split_problem: _problem, elements_outdated: _old, ...rest } = record;
  return { ...rest, parse_state: 'not_split', ...(record.independent_claims.length ? { elements_outdated: true } : {}) };
}
/** 解析失败和没有原文的，权利要求不完整：拆解或确认都会把异常掩盖掉，须先重新抓取 */
function needsText({ parse_state }: PatentRecord) {
  if (parse_state === 'failed' || parse_state === 'not_fetched') throw new UserError('这一件没有取到完整的原文，请先重新抓取');
}
const needsRunner = ({ runsJobs }: ReviewOptions) => { if (!runsJobs) throw new UserError('这里不运行任务，不能重新拆解。请用 pnpm dev 启动门户，不加 --demo'); };
async function requestSplit(tx: Tx, { doc_id, family_id, effective_publication }: PatentRecord) {
  // 编号可能在排队期间更换，另以公开号指明
  if (!(await requestJob(tx, 'split', doc_id, family_id, [doc_id, effective_publication]))) throw new UserError('正在重新拆解，请等它结束');
}

/** 与原文核对过。已退回而上一次的要件仍完整的，等于撤回退回 */
export const markReviewed = (options: ReviewOptions, docId: string, version: string, handler: Handler) =>
  change(options, async (library) => {
    const patent = findPatent(library, docId);
    if (!patent) return null;
    const { record } = patent;
    if (versionOf(patent) !== version) return 'changed';
    if (!record.independent_claims.length) throw new UserError('这一件还没有拆解要件，不能标为已核对');
    if (record.to_confirm_claim_numbers.length) throw new UserError(`权利要求 ${record.to_confirm_claim_numbers.join('、')} 的类型还没有确认，请先在“待处理”中确认`);
    if (record.independent_claims.length !== record.independent_claim_numbers.length) throw new UserError('还有独立权利要求没有拆解，不能标为已核对');
    const { elements_outdated: _old, split_problem: _problem, ...rest } = record;
    return {
      changes: fileChange(options.root, patent, { ...rest, parse_state: 'elements_done', reviewed_by: handler.by, reviewed_on: handler.on }),
      settle: (tx) => logHandled(tx, 'reviewed', { target: docId, title: titleOf(library, patent) }, handler),
    };
  });

/** 退回重拆，或把没有拆成的再拆一次。只拆这一件 */
export async function splitAgain(options: ReviewOptions, docId: string, version: string, handler: Handler): Promise<Record<string, never> | null> {
  needsRunner(options);
  return change(options, async (library) => {
    const patent = findPatent(library, docId);
    if (!patent) return null;
    if (versionOf(patent) !== version) return 'changed';
    needsText(patent.record);
    const next = outdate(patent.record);
    if (!isWaiting({ record: next, text: patent.text })) throw new UserError('这一件没有可以拆解的权利要求');
    if (!next.independent_claim_numbers.length) throw new UserError('没有确定的独立权利要求，请先在“待处理”中确认类型');
    return {
      changes: fileChange(options.root, patent, next),
      settle: async (tx) => {
        await requestSplit(tx, next);
        await logHandled(tx, patent.record.parse_state === 'elements_done' ? 'returned' : 'resplit', { target: docId, title: titleOf(library, patent) }, handler);
      },
    };
  });
}

/** 确认程序判断不了的权利要求类型。独立权利要求有变的重新拆解 */
export const confirmKinds = (options: ReviewOptions, docId: string, { version, kinds }: ConfirmKinds, handler: Handler) =>
  change(options, async (library) => {
    const patent = findPatent(library, docId);
    if (!patent) return null;
    if (versionOf(patent) !== version) return 'changed';
    const { record, text } = patent;
    needsText(record);
    const settled = kinds.filter((k) => !record.to_confirm_claim_numbers.includes(k.claimNo));
    if (settled.length) throw new UserError(`权利要求 ${settled.map((k) => k.claimNo).join('、')} 不用确认类型`);
    const hash = claimsHash(text.claims);
    const confirmed_claim_kinds = [
      ...(record.confirmed_claim_kinds ?? []),
      ...kinds.map(({ claimNo, kind }) => ({ claim_no: claimNo, kind, hash, confirmed_by: handler.by, confirmed_on: handler.on })),
    ].sort((a, b) => a.claim_no - b.claim_no);
    const counts = countClaims(text, { confirmed_claim_kinds });
    // 只有独立权利要求要拆；以前没有拆成的，类型确认后再拆一次
    const again = counts.independent_claim_numbers.length > 0 && (kinds.some((k) => k.kind === 'independent') || record.parse_state === 'not_split') && record.patent_right_type !== 'design';
    if (again) needsRunner(options);
    const { reviewed_by: _by, reviewed_on: _on, ...rest } = record;
    const next: PatentRecord = { ...(again ? outdate(record) : rest), ...counts, confirmed_claim_kinds };
    return {
      changes: fileChange(options.root, patent, next),
      settle: async (tx) => {
        if (again) await requestSplit(tx, next);
        await logHandled(tx, 'kinds', { target: docId, title: titleOf(library, patent), detail: kinds.map((k) => `权利要求 ${k.claimNo} ${KIND_NAME[k.kind]}`).join('、') }, handler);
      },
    };
  });

/** 就地写入核对人和日期，其余的排版和注释不动；写法特殊、不能就地写的返回 undefined */
function signed(source: string, item: YAMLMap, { by, on }: Handler): string | undefined {
  const pair = item.items.find((p) => isScalar(p.key) && p.key.value === 'reviewed_by');
  if (item.flow || item.has('reviewed_on') || !pair || !isScalar(pair.key) || !isScalar(pair.value) || !pair.key.range || !pair.value.range) return undefined;
  const at = pair.key.range[0];
  const [from, to] = pair.value.range;
  const end = source.indexOf('\n', to) < 0 ? source.length : source.indexOf('\n', to);
  const indent = ' '.repeat(at - source.lastIndexOf('\n', at) - 1);
  return `${source.slice(0, from)}${JSON.stringify(by)}${source.slice(to, end)}\n${indent}reviewed_on: ${JSON.stringify(on)}${source.slice(end)}`;
}

/** 设计知识与来源核对过。会参与判定的须由研发负责人审定，这里不接受 */
export const markKnowledgeReviewed = (options: ReviewOptions, recordId: string, version: string, handler: Handler) =>
  change(options, async (library) => {
    const found = library.knowledge.find((k) => k.record.record_id === recordId);
    if (!found) return null;
    if (currentHash(library, found.record) !== version) return 'changed';
    if (requiresApproval(found.record.kind)) throw new UserError('这一类设计知识须由研发负责人审定，不能标为已核对');
    const source = readFileSync(join(options.root, found.where), 'utf8');
    const doc = parseDocument(source);
    const list = doc.get('knowledge');
    const item = isSeq(list) ? list.items.find((k) => isMap(k) && k.get('record_id') === recordId) : undefined;
    if (!isMap(item)) throw new UserError(`${found.where} 里找不到 ${recordId}`);
    return {
      changes: new Map([[found.where, signed(source, item, handler) ?? (item.set('reviewed_by', handler.by), item.set('reviewed_on', handler.on), doc.toString({ lineWidth: 0, flowCollectionPadding: false }))]]),
      settle: (tx) => logHandled(tx, 'reviewed', { target: recordId, title: found.record.statement }, handler),
    };
  });

/** 改好没有通过检查的单条结论，合格的写入并发布。改过不等于核对过，仍标为未经人工核对 */
export const editConclusion = (options: ReviewOptions, id: number, edit: ConclusionEdit, handler: Handler) =>
  change(options, async (library) => {
    const item = await openConclusion(options.db, id);
    if (!item) return null;
    const { domain, record: draft } = item.draft;
    if (!library.vocabularies.has(domain)) throw new UserError(`没有品类 ${domain}`);
    const { metric: _m, value: _v, unit: _u, required_measure: _r, ...kept } = draft;
    const parsed = KnowledgeRecord.safeParse({
      ...kept, record_id: nextRecordId(library), statement: edit.statement, conditions: edit.conditions, sources: edit.sources, reviewed_by: null,
      ...(edit.value === null ? {} : { value: edit.value }), ...(edit.metric ? { metric: edit.metric } : {}), ...(edit.unit ? { unit: edit.unit } : {}),
      ...(edit.requiredMeasure ? { required_measure: edit.requiredMeasure } : {}),
    });
    if (!parsed.success) throw new UserError(describeError(parsed.error).join('\n'));
    const record = parsed.data;
    return {
      changes: appendKnowledge(options.root, domain, record),
      settle: (tx) => closeConclusion(tx, id, { action: 'edited', target: record.record_id, title: record.statement }, handler),
    };
  });

/** 门户处理待处理内容所需的全部操作 */
export const reviewer = (options: ReviewOptions) => ({
  markReviewed: (docId: string, version: string, handler: Handler) => markReviewed(options, docId, version, handler),
  splitAgain: (docId: string, version: string, handler: Handler) => splitAgain(options, docId, version, handler),
  confirmKinds: (docId: string, input: ConfirmKinds, handler: Handler) => confirmKinds(options, docId, input, handler),
  markKnowledgeReviewed: (recordId: string, version: string, handler: Handler) => markKnowledgeReviewed(options, recordId, version, handler),
  editConclusion: (id: number, edit: ConclusionEdit, handler: Handler) => editConclusion(options, id, edit, handler),
});
