// 人工处理：标为已核对、退回重拆、确认权利要求类型、修改单条结论。改动写入 records/ 并发布，处理人和日期另记一行

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeConclusion, type Db, documentTermIds, type Handler, hasChanges, isKnowledgeDisabled, logHandled, openConclusion, pendingKnowledge, requestJob, reservedRecordIds, reserveRecordId, UserError } from '@mech-design/server';
import { claimsHash, type ConclusionDraft, type ConclusionEdit, type ConfirmKinds, countryName, describeError, KnowledgeRecord, type PatentRecord, requiresApproval, type Seen, metricName } from '@mech-design/shared';
import { commitRecords, mustPass, type Tx, withRecords } from './commit-records.ts';
import { otherNumbers } from './compare-versions.ts';
import { knowledgeHash, patentHash } from './content-hash.ts';
import { editKnowledge, mismatchedValues } from './correct-knowledge.ts';
import { type Changes, countClaims, readGood, rewrite } from './family-records.ts';
import { appendKnowledge, nextRecordId, replaceKnowledge } from './ingest/manual-knowledge.ts';
import type { Library, PatentFile } from './library.ts';
import { sourceText } from './source-basis.ts';
import { isWaiting } from './split-family.ts';
import { dropUnusedTerms } from './resolve-term.ts';
import { importLibrary } from './sync-index.ts';

export interface ReviewOptions { db: Db; root: string; /** 有后台程序在运行任务；没有时不能重新拆解和抓取 */ runsJobs: boolean }
interface Plan {
  changes: Changes;
  /** 检查通过后、写文件以前单独保存的 */
  prepare?: () => Promise<unknown>;
  /** 与改动记录同成同败：排上任务，记下处理人 */
  settle: (tx: Tx) => Promise<unknown>;
}

const KIND_NAME = { independent: '独立', dependent: '从属', cross_reference: '引用其他主题', deleted: '已删除', to_confirm: '撤销确认' };

/** 占着锁改记录：全部合格才写入，写入后立即发布。plan 返回 null 表示没有这一条，返回 'changed' 表示页面上看到的不是现在的内容 */
async function change({ db, root }: ReviewOptions, plan: (library: Library) => Promise<Plan | null | 'changed'>): Promise<Record<string, never> | null> {
  return withRecords({ db, root }, async (alive) => {
    const library = readGood(root);
    const planned = await plan(library);
    if (planned === null) return null;
    if (planned === 'changed') {
      // 记录可能改过却没有发布，这样刷新后看到的就是现在的内容
      await importLibrary(db, library);
      throw new UserError('内容已经变了，请刷新页面，看过现在的内容再处理');
    }
    const { changes, prepare, settle } = planned;
    mustPass(root, changes);
    await prepare?.();
    await commitRecords({ db, root, alive }, changes, { settle, words: { action: '处理', untouched: '记录没有改动' } });
    return {};
  });
}

function findPatent(library: Library, docId: string): PatentFile | undefined {
  return library.families.flatMap((f) => f.patents).find((p) => p.record.doc_id === docId);
}
const titleOf = (library: Library, { record }: PatentFile) => `${record.effective_publication} ${library.families.find((f) => f.record.family_id === record.family_id)!.record.title}`;
const fileChange = (root: string, { where, record }: PatentFile, next: PatentRecord): Changes => {
  const content = rewrite(join(root, where), record, next);
  return content === readFileSync(join(root, where), 'utf8') ? new Map() : new Map([[where, content]]);
};

/** 去掉核对，等着重新拆解；上一次的要件留着对照 */
function outdate(record: PatentRecord): PatentRecord {
  const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, split_problem: _problem, elements_outdated: _old, same_model_review: same, ...rest } = record;
  return { ...rest, parse_state: 'not_split', ...(record.independent_claims.length ? { elements_outdated: true, ...(same ? { same_model_review: same } : {}) } : {}) };
}
/** 解析失败和没有原文的，权利要求不完整：拆解或确认都会把异常掩盖掉，须先重新抓取 */
function needsText({ parse_state }: PatentRecord) {
  if (parse_state === 'failed' || parse_state === 'not_fetched') throw new UserError('这一件没有取到完整的原文，请先重新抓取');
}
const needsRunner = ({ runsJobs }: ReviewOptions) => { if (!runsJobs) throw new UserError('这里不运行任务，不能重新拆解。开发环境请用 pnpm dev 启动门户，不加 --demo'); };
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
    if (patentHash(patent) !== version) return 'changed';
    if (!record.independent_claims.length) throw new UserError('这一件还没有拆解要件，不能标为已核对');
    if (record.to_confirm_claim_numbers.length) throw new UserError(`权利要求 ${record.to_confirm_claim_numbers.join('、')} 的类型还没有确认，请先在“待处理”中确认`);
    if (record.independent_claims.length !== record.independent_claim_numbers.length) throw new UserError('还有独立权利要求没有拆解，不能标为已核对');
    const { elements_outdated: _old, split_problem: _problem, ...rest } = record;
    const next: PatentRecord = { ...rest, parse_state: 'elements_done', reviewed_by: handler.by, reviewed_on: handler.on };
    return {
      changes: fileChange(options.root, patent, { ...next, reviewed_hash: patentHash({ record: next, text: patent.text }) }),
      settle: (tx) => logHandled(tx, 'reviewed', { target: docId, title: titleOf(library, patent) }, handler),
    };
  });

/** 退回重拆，或把没有拆成的再拆一次。只拆这一件 */
export async function splitAgain(options: ReviewOptions, docId: string, version: string, handler: Handler): Promise<Record<string, never> | null> {
  needsRunner(options);
  return change(options, async (library) => {
    const patent = findPatent(library, docId);
    if (!patent) return null;
    if (patentHash(patent) !== version) return 'changed';
    needsText(patent.record);
    const next = outdate(patent.record);
    if (!isWaiting({ record: next, text: patent.text })) throw new UserError('这一件没有可以拆解的权利要求');
    if (!next.independent_claim_numbers.length) throw new UserError('没有确定的独立权利要求，请先在“待处理”中确认类型');
    const action = patent.record.parse_state === 'elements_done' ? 'returned' : 'resplit';
    return {
      changes: fileChange(options.root, patent, next),
      settle: async (tx) => {
        await requestSplit(tx, next);
        return logHandled(tx, action, { target: docId, title: titleOf(library, patent) }, handler);
      },
    };
  });
}

/** 确认程序判断不了的权利要求类型，或改掉、撤销以前的确认；程序自己判断出的不能改。独立权利要求有增减的重新拆解 */
export const confirmKinds = (options: ReviewOptions, docId: string, { version, kinds }: ConfirmKinds, handler: Handler) =>
  change(options, async (library) => {
    const patent = findPatent(library, docId);
    if (!patent) return null;
    if (patentHash(patent) !== version) return 'changed';
    const { record, text } = patent;
    needsText(record);
    const confirmed = record.confirmed_claim_kinds ?? [];
    for (const { claimNo, kind } of kinds) {
      const old = confirmed.find((c) => c.claim_no === claimNo);
      if (!old && !record.to_confirm_claim_numbers.includes(claimNo)) throw new UserError(`权利要求 ${claimNo} 不用确认类型`);
      if (kind === (old?.kind ?? 'to_confirm')) throw new UserError(`权利要求 ${claimNo} 的类型没有改变`);
    }
    const hash = claimsHash(text.claims);
    const list = [
      ...confirmed.filter((c) => !kinds.some((k) => k.claimNo === c.claim_no)),
      ...kinds.flatMap(({ claimNo, kind }) => (kind === 'to_confirm' ? [] : [{ claim_no: claimNo, kind, hash, confirmed_by: handler.by, confirmed_on: handler.on }])),
    ].sort((a, b) => a.claim_no - b.claim_no);
    const decided = list.length ? { confirmed_claim_kinds: list } : {};
    const counts = countClaims(text, decided);
    const independent = counts.independent_claim_numbers;
    const moved = independent.join() !== record.independent_claim_numbers.join();
    // 只有独立权利要求要拆；以前没有拆成的，类型确认后再拆一次
    const outdated = record.patent_right_type !== 'design' && (moved || record.parse_state === 'not_split');
    const again = outdated && independent.length > 0;
    if (again) needsRunner(options);
    const { confirmed_claim_kinds: _kinds, ...rest } = record;
    const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, ...unreviewed } = rest;
    const claims = record.independent_claims.filter((c) => independent.includes(c.claim_no));
    const next: PatentRecord = { ...(outdated ? outdate({ ...rest, independent_claims: claims }) : unreviewed), ...counts, ...decided };
    const changes = fileChange(options.root, patent, next);
    dropUnusedTerms(options.root, library, changes, record, claims, await documentTermIds(options.db));
    return {
      changes,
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
      changes: new Map([[found.where, editKnowledge(readFileSync(join(options.root, found.where), 'utf8'), recordId, { reviewed_by: handler.by, reviewed_on: handler.on, reviewed_hash: version }, '请直接修改记录文件')]]),
      settle: (tx) => logHandled(tx, 'reviewed', { target: recordId, title: found.record.statement }, handler),
    };
  });

/** 上次修改时已经写进记录的那一条。预定的编号被直接写进文件的另一条占用时，不能当成它 */
const writtenOf = (library: Library, { draft: { domain, record, replaces }, recordId }: { draft: ConclusionDraft; recordId: string | null }) =>
  replaces ? library.knowledge.find((k) => k.record.record_id === replaces) :
  library.knowledge.find((k) => k.record.record_id === recordId && k.packageId === domain && k.record.kind === record.kind && k.record.credibility === record.credibility);

/** 不换掉已有的、另存为一条时写进记录的那一条；预定的编号是已有那一条的，说明以前选的是换掉 */
const separateOf = (library: Library, { draft: { replaces, ...draft }, recordId }: Parameters<typeof writtenOf>[1]) => writtenOf(library, { draft, recordId: recordId === replaces ? null : recordId });

type Base = NonNullable<ConclusionDraft['base']>;
/** 换掉已有的一条时，留住后来由人补充的来源、引文、部位和故障现象 */
function withAdded(content: KnowledgeRecord, old: KnowledgeRecord, { sources, component_slots: slots, architectures, symptom_tags: symptoms, sub_architecture: sub }: Base['added']): KnowledgeRecord {
  const join = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
  return {
    ...content, sources: join(content.sources, sources), ...tracked(sources, old.source_quotes, old.source_basis),
    ...(slots.length || architectures.length ? { applies_to: { component_slots: join(content.applies_to?.component_slots, slots), architectures: join(content.applies_to?.architectures, architectures) } } : {}),
    // 故障现象只用于失效模式
    ...(content.kind === 'failure_mode' ? { symptom_tags: join(content.symptom_tags, symptoms) } : {}),
    ...(sub && !content.sub_architecture ? { sub_architecture: sub } : {}),
  };
}
/** 仍是进入待处理时的样子，核对也没有变；或已经是这次要写的、还没有人核对，是上次写好文件后中断的 */
function isAsSeen(library: Library, now: KnowledgeRecord, { hash, review }: Seen, next: KnowledgeRecord): boolean {
  const same = (to: Partial<Base['review']>) => (['reviewed_by', 'reviewed_on', 'reviewed_hash', 'severity'] as const).every((k) => (now[k] ?? null) === (to[k] ?? null));
  const current = knowledgeHash(library, now);
  return (current === hash && same(review)) || (current === knowledgeHash(library, next) && same({}));
}
/** 上次写好文件后中断的那一条，之后有没有人动过；动过的不能再盖掉或删掉 */
async function touchedSince(db: Db, { record_id: id, reviewed_by: by }: KnowledgeRecord): Promise<string | undefined> {
  return by ? '核对' : (await isKnowledgeDisabled(db, id)) ? '停用' : (await hasChanges(db, id)) ? '更正或审定' : undefined;
}

/** 去掉了的来源，引文和校验值也不留；没有引文的不由程序跟踪 */
function tracked(sources: string[], quotes: KnowledgeRecord['source_quotes'], basis: KnowledgeRecord['source_basis']): Pick<KnowledgeRecord, 'source_quotes' | 'source_basis'> {
  const left = quotes?.filter((q) => sources.includes(q.source)) ?? [];
  if (!left.length || !basis || (basis.comparison && left.length < quotes!.length)) return {};
  const texts = Object.fromEntries(Object.entries(basis.texts ?? {}).filter(([s]) => left.some((q) => q.source === s)));
  return { source_quotes: left, source_basis: { ...(Object.keys(texts).length ? { texts } : {}), ...(basis.comparison ? { comparison: basis.comparison } : {}) } };
}

/** 来源改成同族另一国的，引文换成那一国的原文 */
function withVersions({ record: { source_quotes: quotes = [], source_basis: basis }, versions }: ConclusionDraft, sources: string[]): [KnowledgeRecord['source_quotes'], KnowledgeRecord['source_basis']] {
  const chosen = (versions?.others ?? []).filter((v) => v.quotes && v.hash && sources.includes(v.source) && !quotes.some((q) => q.source === v.source));
  if (!chosen.length) return [quotes, basis];
  return [[...quotes, ...chosen.flatMap((v) => v.quotes!.map((text) => ({ source: v.source, text })))], { ...basis, texts: { ...basis?.texts, ...Object.fromEntries(chosen.map((v) => [v.source, v.hash!])) } }];
}

/** 改好没有通过检查的单条结论，合格的写入并发布。改过不等于核对过，仍标为未经人工核对 */
export const editConclusion = (options: ReviewOptions, id: number, edit: ConclusionEdit, handler: Handler) =>
  change(options, async (library) => {
    const item = await openConclusion(options.db, id);
    if (!item) return null;
    if (item.version !== edit.version) return 'changed';
    const { domain, record: draft } = item.draft;
    if (!library.vocabularies.has(domain)) throw new UserError(`没有品类 ${domain}`);
    // 上次写好文件后中断的，已经在记录里，更新那一条，不重复新增
    const { base } = item.draft;
    if (edit.asNew && !base) throw new UserError('这一条不能另存，请刷新页面');
    if (base && edit.asNew === undefined) throw new UserError('请选择换掉还是另存');
    const replaces = edit.asNew ? undefined : item.draft.replaces;
    const written = edit.asNew ? separateOf(library, item) : writtenOf(library, item);
    const separate = separateOf(library, item);
    if (replaces && base && separate) throw new UserError(`上次已经另存为 ${separate.record.record_id}，请选“另存一条”`);
    const touched = separate && (await touchedSince(options.db, separate.record));
    if (touched) throw new UserError(`${separate.record.record_id} 已经收录，之后又有人${touched}过，没有再改。请选“${item.draft.replaces ? '保持原样' : '不收录'}”关掉这一条，已经收录的会留着`);
    // 预定的是已有那一条的编号，说明以前选的是换掉
    const reserved = item.recordId === item.draft.replaces ? null : item.recordId;
    const taken = !written && library.knowledge.some((k) => k.record.record_id === reserved);
    const { metric: _m, value: _v, unit: _u, required_measure: _r, source_quotes: _q, source_basis: _b, ...kept } = draft;
    if (replaces && !written) throw new UserError(`${replaces} 已经不在记录里，请选“${base ? '另存一条' : '不收录'}”`);
    if (replaces && (await isKnowledgeDisabled(options.db, replaces))) throw new UserError(`${replaces} 已停用，请先恢复${base ? '，或选“另存一条”' : ''}`);
    if (replaces && Object.values(await pendingKnowledge(options.db, replaces)).some(Boolean)) throw new UserError(`${replaces} 还有待发布的改动，请先在“发布更新”页发布或撤回`);
    const parsed = KnowledgeRecord.safeParse({
      ...kept, record_id: written ? written.record.record_id : taken || !reserved ? nextRecordId(library, await reservedRecordIds(options.db)) : reserved, statement: edit.statement, conditions: edit.conditions, sources: edit.sources, reviewed_by: null,
      ...tracked(edit.sources, ...withVersions(item.draft, edit.sources)),
      ...(edit.value === null ? {} : { value: edit.value }), ...(edit.metric ? { metric: metricName(edit.metric, edit.unit) } : {}), ...(edit.unit ? { unit: edit.unit } : {}),
      ...(edit.requiredMeasure ? { required_measure: edit.requiredMeasure } : {}),
      // 严重度只由研发负责人审定时填
      ...(draft.kind === 'failure_mode' ? { severity: null } : {}),
    });
    if (!parsed.success) throw new UserError(describeError(parsed.error).join('\n'));
    const record = replaces && base ? withAdded(parsed.data, written!.record, base.added) : parsed.data;
    const seen = base ?? item.draft.seen;
    if (replaces && seen && !isAsSeen(library, written!.record, seen, record)) {
      // 记录可能改过却没有发布，这样看到的才是现在的内容
      await importLibrary(options.db, library);
      throw new UserError(`${replaces} 在这之后改过，请先查看现在的内容${base ? '' : '。仍要改的，请报告错误后更正，这一条选“保持原样”'}`);
    }
    const { record_id: recordId, value, unit } = record;
    const wrong = value === undefined || !unit ? [] : mismatchedValues(record.statement, value, unit);
    // 换成另一国为准的，写的数值也须是那一国的
    const others = item.draft.versions && !edit.sources.includes(item.draft.versions.source) ? item.draft.versions.others.filter((v) => v.quotes && edit.sources.includes(v.source)) : [];
    for (const v of others) {
      const text = sourceText(library, v.source) ?? '';
      const numbers = otherNumbers([record.statement, record.required_measure ?? '', ...(value === undefined || !unit ? [] : [`${value}${unit === '1' ? '' : ` ${unit}`}`])].join('\n'), v.quotes!, { text, language: v.language });
      if (numbers) throw new UserError(`${countryName(v.country)}的原文里没有 ${numbers.mine}${numbers.other ? `，写的是 ${numbers.other}` : ''}，请按选定的原文改结论`);
    }
    if (wrong.length) throw new UserError(`结论里写的是 ${wrong.join('、')}，与数值 ${value}${unit === '1' ? '' : ` ${unit}`} 不一致，请改成一致`);
    return {
      changes: written ? replaceKnowledge(options.root, written.where, recordId, record) : appendKnowledge(options.root, domain, record),
      prepare: () => reserveRecordId(options.db, id, recordId),
      settle: (tx) => closeConclusion(tx, id, { action: 'edited', target: recordId, title: record.statement }, handler),
    };
  });

/** 不收录：只用于单条结论，专利不能这样隐藏。上次修改中断、已经写进记录的，一并移除，之后有人动过的除外 */
export const dropConclusion = (options: ReviewOptions, id: number, version: string, handler: Handler) =>
  change(options, async (library) => {
    const item = await openConclusion(options.db, id);
    if (!item) return null;
    if (item.version !== version) return 'changed';
    // 来源变了、要由人决定的，原来那一条保持原样
    const written = separateOf(library, item);
    // 之后有人动过的不删，如实记成已经收录
    if (written && (await touchedSince(options.db, written.record))) {
      const { record_id: target, statement: title } = written.record;
      return { changes: new Map(), settle: (tx) => closeConclusion(tx, id, { action: 'edited', target, title }, handler) };
    }
    return {
      changes: written ? replaceKnowledge(options.root, written.where, written.record.record_id, null) : new Map(),
      settle: (tx) => closeConclusion(tx, id, { action: 'dropped', target: null }, handler),
    };
  });

/** 门户处理待处理内容所需的全部操作 */
export const reviewer = (options: ReviewOptions) => ({
  markReviewed: (docId: string, version: string, handler: Handler) => markReviewed(options, docId, version, handler),
  splitAgain: (docId: string, version: string, handler: Handler) => splitAgain(options, docId, version, handler),
  confirmKinds: (docId: string, input: ConfirmKinds, handler: Handler) => confirmKinds(options, docId, input, handler),
  markKnowledgeReviewed: (recordId: string, version: string, handler: Handler) => markKnowledgeReviewed(options, recordId, version, handler),
  editConclusion: (id: number, edit: ConclusionEdit, handler: Handler) => editConclusion(options, id, edit, handler),
  dropConclusion: (id: number, version: string, handler: Handler) => dropConclusion(options, id, version, handler),
});
