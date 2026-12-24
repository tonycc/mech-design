// 人工处理：标为已核对、退回重拆、确认权利要求类型、修改单条结论。改动写入 records/ 并发布，处理人和日期另记一行

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeConclusion, type Db, type Handler, isKnowledgeDisabled, logHandled, openConclusion, requestJob, UserError, wasHandled, withFetchLock } from '@mech-design/server';
import { claimContentHash, claimsHash, type ConclusionEdit, type ConfirmKinds, describeError, KnowledgeRecord, type PatentRecord, patentVersion, requiresApproval, withConfirmedKinds } from '@mech-design/shared';
import { commitRecords, mustPass, type Tx } from './commit-records.ts';
import { editKnowledge } from './correct-knowledge.ts';
import { type Changes, countClaims, readGood, rewrite } from './family-records.ts';
import { appendKnowledge, nextRecordId } from './ingest/manual-knowledge.ts';
import type { Library, PatentFile } from './library.ts';
import { isWaiting } from './split-family.ts';
import { importLibrary, knowledgeHash } from './sync-index.ts';

export interface ReviewOptions { db: Db; root: string; /** 有后台程序在运行任务；没有时不能重新拆解和抓取 */ runsJobs: boolean }
interface Plan { changes: Changes; /** 与改动记录同成同败：排上任务，记下处理人；返回处理记录的编号 */ settle: (tx: Tx) => Promise<number> }

const KIND_NAME = { independent: '独立', dependent: '从属', cross_reference: '引用其他主题', deleted: '已删除' };

/** 占着锁改记录：全部合格才写入，写入后立即发布。plan 返回 null 表示没有这一条，返回 'changed' 表示页面上看到的不是现在的内容 */
async function change({ db, root }: ReviewOptions, plan: (library: Library) => Promise<Plan | null | 'changed'>): Promise<Record<string, never> | null> {
  return withFetchLock(db, async (alive) => {
    const library = readGood(root);
    const planned = await plan(library);
    if (planned === null) return null;
    if (planned === 'changed') {
      // 记录可能改过却没有发布，这样刷新后看到的就是现在的内容
      await importLibrary(db, library);
      throw new UserError('内容已经变了，请刷新页面，看过现在的内容再处理');
    }
    const { changes, settle } = planned;
    mustPass(root, changes);
    await commitRecords({ db, root, alive }, changes, { settle, settled: wasHandled, words: { action: '处理', untouched: '记录没有改动' } });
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
        return logHandled(tx, patent.record.parse_state === 'elements_done' ? 'returned' : 'resplit', { target: docId, title: titleOf(library, patent) }, handler);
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
        return logHandled(tx, 'kinds', { target: docId, title: titleOf(library, patent), detail: kinds.map((k) => `权利要求 ${k.claimNo} ${KIND_NAME[k.kind]}`).join('、') }, handler);
      },
    };
  });

/** 设计知识与来源核对过。会参与判定的须由研发负责人审定，这里不接受 */
export const markKnowledgeReviewed = (options: ReviewOptions, recordId: string, version: string, handler: Handler) =>
  change(options, async (library) => {
    const found = library.knowledge.find((k) => k.record.record_id === recordId);
    if (!found) return null;
    if (knowledgeHash(library, found.record) !== version) return 'changed';
    if (requiresApproval(found.record.kind)) throw new UserError('这一类设计知识须由研发负责人审定，不能标为已核对');
    if (await isKnowledgeDisabled(options.db, recordId)) throw new UserError('这一条已停用，请先恢复再标为已核对');
    return {
      changes: new Map([[found.where, editKnowledge(readFileSync(join(options.root, found.where), 'utf8'), recordId, { reviewed_by: handler.by, reviewed_on: handler.on }, '请直接修改记录文件')]]),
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
