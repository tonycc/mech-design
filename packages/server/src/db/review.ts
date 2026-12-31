// 待处理：异常由库里的内容现查现列，处理完或自动补上后就不再列出；单条结论没有发布，存在 review_items 里

import { ConclusionDraft, type KnowledgeRecord, patentVersion, recordHash, type ReviewAction, type Wording } from '@mech-design/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { dataSources, documentConclusions, extractedConclusions, ingestJobs, labelFailures, pendingFetches, reviewItems, unplacedFamilies, uploadedFiles } from './collection-schema.ts';
import { enqueueManualJob, requestJob } from './jobs.ts';
import type { Handler } from './overrides.ts';
import { readPage } from './pages.ts';
import { designKnowledge, domainVocabularies, patentClaims, patentDocuments, libraryHistory } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';

const patent = {
  docId: patentDocuments.docId, familyId: patentDocuments.familyId, country: patentDocuments.country, publication: patentDocuments.effectivePublication, title: patentDocuments.title,
  textLanguage: patentDocuments.textLanguage, parseState: patentDocuments.parseState, splitProblem: patentDocuments.splitProblem,
};

/** 现在要处理的，按类型分列 */
export async function readReview(tx: Tx) {
  const jobs = await tx.select({ id: ingestJobs.id, kind: ingestJobs.kind, request: ingestJobs.request, targets: ingestJobs.targets, familyId: ingestJobs.familyId, state: ingestJobs.state, step: ingestJobs.step }).from(ingestJobs)
    .where(inArray(ingestJobs.state, ['queued', 'running', 'failed']));
  const missing = await tx.select({ ...patent, awaiting: sql<string>`${patentDocuments.awaiting}`, tried: pendingFetches.reason }).from(patentDocuments)
    .leftJoin(pendingFetches, eq(pendingFetches.publication, patentDocuments.awaiting))
    // 只是说明书不全的不算：权利要求照常可用。没取到原文的不用人处理，自动重试，在专利页写明
    .where(and(isNotNull(patentDocuments.awaiting), ne(patentDocuments.parseState, 'not_fetched'), or(eq(patentDocuments.parseState, 'failed'), ne(patentDocuments.awaiting, patentDocuments.effectivePublication))))
    .orderBy(asc(patentDocuments.familyId), asc(patentDocuments.docId));
  // 解析失败的权利要求不完整，只列在上面
  const doubtful = await tx.select({ ...patent, claimNo: patentClaims.claimNo, text: patentClaims.text, refersTo: patentClaims.refersTo }).from(patentClaims).innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId))
    .where(and(eq(patentClaims.kind, 'to_confirm'), ne(patentDocuments.parseState, 'failed'))).orderBy(asc(patentDocuments.familyId), asc(patentDocuments.docId), asc(patentClaims.claimNo));
  const cited = doubtful.length ? await tx.select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, text: patentClaims.text }).from(patentClaims).where(inArray(patentClaims.docId, [...new Set(doubtful.map((c) => c.docId))])).orderBy(asc(patentClaims.claimNo)) : [];
  const has = (kind: 'independent' | 'to_confirm') => sql`exists (select 1 from ${patentClaims} where ${patentClaims.docId} = ${patentDocuments.docId} and ${patentClaims.kind} = ${kind})`;
  const waiting = await tx.select(patent).from(patentDocuments)
    // 没有确定的独立权利要求时，须先确认类型
    .where(and(eq(patentDocuments.parseState, 'not_split'), ne(patentDocuments.patentRightType, 'design'), has('independent')))
    .orderBy(asc(patentDocuments.familyId), asc(patentDocuments.docId));
  // 还没拆过的，有任务在做或失败待重试时不列（复查法律状态、提炼设计知识和补抓 PDF 的不拆解，不算）；任务关闭后要列出来，否则没有人知道
  const split = waiting.filter((p) => p.splitProblem || !jobs.some((j) => j.familyId === p.familyId && !['status', 'knowledge', 'pdf'].includes(j.kind) && (j.kind !== 'split' || j.request === p.docId || j.targets.includes(p.publication))));
  const claims = await hashesOf(tx, [...split, ...doubtful].map((p) => p.docId));
  const versionOf = (p: { docId: string; publication: string; parseState: string; splitProblem: string | null }) =>
    patentVersion({ effectivePublication: p.publication, parseState: p.parseState, splitProblem: p.splitProblem }, claims.filter((c) => c.docId === p.docId));

  const vocabularies = await tx.select().from(domainVocabularies);
  const unplaced = await tx.select().from(unplacedFamilies).orderBy(asc(unplacedFamilies.heldAt), asc(unplacedFamilies.familyId));
  const unchecked = await tx.selectDistinct({ familyId: patentDocuments.familyId, title: patentDocuments.title, slots: patentDocuments.slotsUnchecked }).from(patentDocuments)
    .where(ne(patentDocuments.slotsUnchecked, {})).orderBy(asc(patentDocuments.familyId));
  const failures = await tx.select().from(labelFailures);
  const conclusions = await tx.select({ id: reviewItems.id, title: reviewItems.title, reason: sql<string>`${reviewItems.reason}`, draft: sql<ConclusionDraft>`${reviewItems.draft}`, wordings: reviewItems.wordings }).from(reviewItems)
    .where(isNull(reviewItems.action)).orderBy(asc(reviewItems.id));
  return {
    missing: missing.map(({ tried, awaiting, ...p }) => ({
      ...p, awaiting, tried,
      reason: p.parseState === 'failed' ? '解析失败' : `有更新的 ${awaiting}，还没有换用`,
      job: jobs.find((j) => j.kind === 'retry' && j.request === p.familyId && j.state !== 'failed')?.id ?? null,
    })),
    kinds: [...new Set(doubtful.map((c) => c.docId))].map((docId) => {
      const own = doubtful.filter((c) => c.docId === docId);
      const { claimNo: _n, text: _t, refersTo: _r, ...p } = own[0]!;
      return { ...p, version: versionOf(p), claims: own.map(({ claimNo, text, refersTo }) => ({ claimNo, text, /** 提到的其他权利要求 */ cited: cited.filter((c) => c.docId === docId && refersTo.includes(c.claimNo)).map(({ docId: _d, ...c }) => c) })) };
    }),
    split: split.map((p) => ({ ...p, version: versionOf(p) })),
    // 已经选过、任务还没做完的不再列；任务失败的在待办里处理
    slots: unplaced.filter((u) => !jobs.some((j) => ['fetch', 'upload'].includes(j.kind) && j.request === u.request)).map((u) => {
      const v = vocabularies.find((x) => x.domainId === u.domainId);
      return { familyId: u.familyId, title: u.title, request: u.request, reason: u.reason, claim: u.claim, slots: (v?.componentSlots ?? []).map((id) => ({ id, name: v!.slotNames[id] ?? id })) };
    }),
    /** 品类增加部位以后还没有按它标注的，按品类归拢 */
    labels: vocabularies.flatMap((v) => {
      // 刚入库、接着就要拆解的先不列，拆解时会按全部部位标注。还在等着抓取的和失败的不算，否则一直列不出来
      const families = unchecked.filter((f) => f.slots[v.domainId] && !jobs.some((j) => j.familyId === f.familyId && j.state !== 'failed' && ['publish', 'pdf', 'split', 'publish_split'].includes(j.step) && !['knowledge', 'pdf'].includes(j.kind))).map(({ familyId, title, slots }) => ({
        familyId, title, slots: slots[v.domainId]!.map((s) => v.slotNames[s] ?? s),
        reason: failures.find((x) => x.domainId === v.domainId && x.familyId === familyId && x.slots.some((s) => slots[v.domainId]!.includes(s)))?.reason ?? null,
      }));
      return families.length ? [{ domain: v.domainId, name: v.name, families, job: jobs.find((j) => j.kind === 'label' && j.request === v.domainId && j.state !== 'failed')?.id ?? null }] : [];
    }),
    conclusions: conclusions.map(({ wordings, ...x }) => {
      const version = conclusionVersion(x.reason, x.draft);
      return { ...x, version, /** 照另几国的原文写好的；还没有写的为 null */ wordings: wordings?.version === version ? wordings.list : null };
    }),
  };
}

/** 计算校验值所需的各条权利要求 */
async function hashesOf(tx: Pick<Tx, 'select'>, docIds: string[]) {
  if (!docIds.length) return [];
  return tx.select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, kind: patentClaims.kind, contentHash: patentClaims.contentHash }).from(patentClaims).where(inArray(patentClaims.docId, [...new Set(docIds)])).orderBy(asc(patentClaims.docId), asc(patentClaims.claimNo));
}

/** 与同一份文件或同一家族的另一条重复的，原因里写着那一条的正文，没有写编号 */
export const REPEATED = /可能与另一条结论重复，出自同一处原文：([\s\S]*?)(?=。相关的旧结论：|$)/;
const SAME = /^复核认为与 (\S+) 意思相同，没有自动合并：/;
/** 可能与它重复的那一条的编号；那一条没有发布时为 undefined */
export async function repeatedRecord(tx: Pick<Tx, 'select'>, id: number, reason: string): Promise<string | undefined> {
  const named = SAME.exec(reason)?.[1];
  if (named) return named;
  const text = REPEATED.exec(reason)?.[1];
  if (!text) return undefined;
  for (const [table, group] of [[extractedConclusions, extractedConclusions.familyId], [documentConclusions, documentConclusions.uploadId]] as const) {
    const [own] = await tx.select({ group }).from(table).where(eq(table.reviewItemId, id));
    if (!own) continue;
    const [found] = await tx.select({ id: table.recordId }).from(table).where(and(eq(group, own.group), isNotNull(table.recordId), sql`${table.record} ->> 'statement' = ${text}`));
    return found?.id ?? undefined;
  }
  return undefined;
}

/** 待处理页显示的，另带上可能重复的那一条现在的内容 */
export const listReview = (db: Db) =>
  snapshot(db, async (tx) => {
    const review = await readReview(tx);
    const conclusions = [];
    for (const c of review.conclusions) {
      const recordId = await repeatedRecord(tx, c.id, c.reason);
      const [twin] = recordId ? await tx.select({ recordId: designKnowledge.recordId, statement: designKnowledge.statement, conditions: designKnowledge.conditions, requiredMeasure: designKnowledge.requiredMeasure, metric: designKnowledge.metric, value: designKnowledge.value, unit: designKnowledge.unit, hash: designKnowledge.contentHash }).from(designKnowledge).where(eq(designKnowledge.recordId, recordId)) : [];
      conclusions.push({ ...c, twin: twin ?? null });
    }
    return { ...review, conclusions };
  });
export type ReviewList = Awaited<ReturnType<typeof listReview>>;
/** 处理记录，新的在前 */
export const listHandled = (db: Db, page?: string) =>
  readPage(db, page, (tx) => tx.$count(reviewItems, isNotNull(reviewItems.action)), (tx, limit, offset) =>
    tx.select({ id: reviewItems.id, target: reviewItems.target, title: reviewItems.title, action: sql<ReviewAction>`${reviewItems.action}`, detail: reviewItems.detail, handledBy: sql<string>`${reviewItems.handledBy}`, handledOn: sql<string>`${reviewItems.handledOn}` })
      .from(reviewItems).where(isNotNull(reviewItems.action)).orderBy(desc(reviewItems.handledOn), desc(reviewItems.id)).limit(limit).offset(offset));

/** 记下谁在哪天怎么处理的 */
export async function logHandled(tx: Pick<Tx, 'insert'>, action: ReviewAction, { target, title, detail }: { target: string; title: string; detail?: string | undefined }, { by, on }: Handler): Promise<number> {
  const [row] = await tx.insert(reviewItems).values({ action, target, title, detail: detail ?? null, handledBy: by, handledOn: on }).returning({ id: reviewItems.id });
  return row!.id;
}

/** 按新增的部位补标一个品类以前入库的家族。已经在做的，返回那个任务 */
export const labelDomain = (db: Db, domain: string, by: string) =>
  db.transaction(async (tx) => {
    await oneAtATime(tx);
    if (!(await tx.$count(domainVocabularies, eq(domainVocabularies.domainId, domain)))) return null;
    if (!(await tx.$count(patentDocuments, sql`${patentDocuments.slotsUnchecked} ? ${domain}`))) throw new UserError('已经全部标注过，请刷新页面');
    await requestJob(tx, 'label', domain, null, { reason: '标注新增的部位', by, via: '待处理' });
    const [job] = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'label'), eq(ingestJobs.request, domain), inArray(ingestJobs.state, ['queued', 'running'])));
    return { jobId: job!.id };
  });
/** 记下一个家族为什么没有标成，标成后去掉 */
export const saveLabelFailure = (db: Pick<Db, 'insert'>, failure: typeof labelFailures.$inferInsert) =>
  db.insert(labelFailures).values(failure).onConflictDoUpdate({ target: [labelFailures.domainId, labelFailures.familyId], set: { slots: failure.slots, reason: failure.reason } });
export const clearLabelFailure = (db: Pick<Db, 'delete'>, domain: string, familyId: string) =>
  db.delete(labelFailures).where(and(eq(labelFailures.domainId, domain), eq(labelFailures.familyId, familyId)));

/** 单条结论没有通过检查时存下来，等人修改或不收录 */
export async function holdConclusion(db: Pick<Db, 'insert'>, reason: string, input: ConclusionDraft): Promise<number> {
  const draft = ConclusionDraft.parse(input);
  const [row] = await db.insert(reviewItems).values({ title: draft.record.statement || '没有写明结论', reason, draft }).returning({ id: reviewItems.id });
  return row!.id;
}
/** 等人处理的内容的校验值：提炼时可能就地换成新的草稿。须用从库里读出的草稿来算 */
export const conclusionVersion = (reason: string, draft: ConclusionDraft) => recordHash([reason, draft]);
/** 还没处理的单条结论；处理过的说明原因，没有的返回 null。recordId 是上次修改时预定的编号 */
export async function openConclusion(tx: Pick<Tx, 'select'>, id: number): Promise<{ title: string; reason: string; draft: ConclusionDraft; recordId: string | null; version: string; /** 照另几国的原文写好的，草稿换了的不算 */ wordings: Wording[] | null } | null> {
  const [row] = await tx.select().from(reviewItems).where(eq(reviewItems.id, id));
  if (!row?.draft) return null;
  if (row.action) throw new UserError('这一条已经处理过，请刷新页面');
  const version = conclusionVersion(row.reason!, row.draft);
  return { title: row.title, reason: row.reason!, draft: row.draft, recordId: row.target, version, wordings: row.wordings?.version === version ? row.wordings.list : null };
}
/** 写入以前先存下预定的编号，别的记录不再占用 */
export const reserveRecordId = (db: Pick<Db, 'update'>, id: number, recordId: string) => db.update(reviewItems).set({ target: recordId }).where(and(eq(reviewItems.id, id), isNull(reviewItems.action)));
/** 别的记录不能占用的编号：预定了还没有用上的，以及从文档或专利得出、可能已经被人删掉的，占用了就认不出是删掉的；以前用过的也不再用，免得修改历史混在一起 */
export const reservedRecordIds = async (db: Pick<Db, 'select' | 'selectDistinct'>) => [
  ...(await db.select({ id: reviewItems.target }).from(reviewItems).where(and(or(isNull(reviewItems.action), eq(reviewItems.action, 'edited')), isNotNull(reviewItems.target)))),
  ...(await db.select({ id: documentConclusions.recordId }).from(documentConclusions).where(isNotNull(documentConclusions.recordId))),
  ...(await db.select({ id: extractedConclusions.recordId }).from(extractedConclusions).where(isNotNull(extractedConclusions.recordId))),
  ...(await db.selectDistinct({ id: libraryHistory.recordId }).from(libraryHistory).where(eq(libraryHistory.kind, 'knowledge'))),
].map((r) => r.id!);
/** 同时处理的，只有先到的一个算数 */
export async function closeConclusion(tx: Pick<Tx, 'update'>, id: number, change: { action: 'edited'; target: string; title: string; detail?: string } | { action: 'dropped'; target: null }, { by, on }: Handler): Promise<number> {
  const { rowCount } = await tx.update(reviewItems).set({ ...change, handledBy: by, handledOn: on }).where(and(eq(reviewItems.id, id), isNull(reviewItems.action)));
  if (!rowCount) throw new UserError('这一条已经处理过，请刷新页面');
  return id;
}

/** 存下照另几国的原文写好的结论；草稿在这期间换了的不存 */
export const saveWordings = (db: Db, id: number, version: string, list: Wording[]) =>
  db.transaction(async (tx) => {
    const [row] = await tx.select().from(reviewItems).where(and(eq(reviewItems.id, id), isNull(reviewItems.action))).for('update');
    if (!row?.draft || conclusionVersion(row.reason!, row.draft) !== version) return false;
    await tx.update(reviewItems).set({ wordings: { version, list } }).where(eq(reviewItems.id, id));
    return true;
  });

/** 各国各写一条时，多出来的一条也留下来历，来源变了照样重新提炼 */
export async function closeAlso(tx: Tx, id: number, change: { target: string; title: string; detail: string }, { by, on }: Handler): Promise<void> {
  const [item] = await tx.select().from(reviewItems).where(eq(reviewItems.id, id));
  const [copy] = await tx.insert(reviewItems).values({ ...change, reason: item!.reason, draft: item!.draft, action: 'edited', handledBy: by, handledOn: on }).returning({ id: reviewItems.id });
  const [row] = await tx.select().from(extractedConclusions).where(eq(extractedConclusions.reviewItemId, id));
  if (!row) return;
  const { id: _id, ...rest } = row;
  await tx.insert(extractedConclusions).values({ ...rest, reviewItemId: copy!.id });
}
/** 有没有人改过、收录过这一条 */
export const isHandWritten = async (db: Pick<Db, '$count'>, recordId: string) => (await db.$count(reviewItems, and(eq(reviewItems.action, 'edited'), eq(reviewItems.target, recordId)))) > 0;
/**
 * 原来提炼出 recordId 的那几条被 id 这一条换掉了：记成不收录，重新提炼时不再拿它更新这个编号。给它补充过出处的不动。
 * 出自别的家族的，引文还留在记录里，改记成补充的出处，来源变了照样撤回或交给人
 */
export async function retireWritten(tx: Tx, id: number, domain: string, recordId: string, { record, hash }: { record: KnowledgeRecord; hash: string }, { by, on }: Handler): Promise<void> {
  const [own] = await tx.select({ familyId: extractedConclusions.familyId }).from(extractedConclusions).where(eq(extractedConclusions.reviewItemId, id));
  for (const row of await tx.select().from(extractedConclusions).where(and(eq(extractedConclusions.recordId, recordId), isNull(extractedConclusions.sameAs)))) {
    if (row.familyId === own?.familyId) continue;
    const members = await tx.select({ docId: patentDocuments.docId }).from(patentDocuments).where(eq(patentDocuments.familyId, row.familyId));
    const sources = members.map((m) => `${m.docId}#description`);
    const quotes = (record.source_quotes ?? []).filter((q) => sources.includes(q.source));
    if (quotes.length) await tx.update(extractedConclusions).set({ sameAs: recordId, writtenHash: hash, added: { sources: record.sources.filter((s) => sources.includes(s)), quotes } }).where(eq(extractedConclusions.id, row.id));
  }
  for (const table of [extractedConclusions, documentConclusions] as const) {
    const same = and(eq(table.recordId, recordId), ...(table === extractedConclusions ? [isNull(extractedConclusions.sameAs)] : []));
    for (const row of await tx.select({ id: table.id, record: table.record }).from(table).where(same)) {
      const [item] = await tx.insert(reviewItems).values({ title: row.record.statement, reason: `已换成新提炼的，编号仍是 ${recordId}`, draft: ConclusionDraft.parse({ domain, record: row.record }), action: 'dropped', detail: `${recordId} 换成了新的`, handledBy: by, handledOn: on }).returning({ id: reviewItems.id });
      await tx.update(table).set({ recordId: null, reviewItemId: item!.id }).where(eq(table.id, row.id));
    }
  }
}

/** 一件专利没有取全的：为什么、会不会自动重试、是不是正在取。都取全了为 null */
export const fetchStateOf = (db: Db, docId: string) =>
  snapshot(db, async (tx) => {
    const [doc] = await tx.select({ familyId: patentDocuments.familyId, awaiting: patentDocuments.awaiting, tried: pendingFetches.reason, nextTryAt: pendingFetches.nextTryAt }).from(patentDocuments)
      .leftJoin(pendingFetches, eq(pendingFetches.publication, patentDocuments.awaiting)).where(eq(patentDocuments.docId, docId));
    if (!doc?.awaiting) return null;
    const [job] = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'retry'), eq(ingestJobs.request, doc.familyId), inArray(ingestJobs.state, ['queued', 'running'])));
    return { reason: doc.tried, retries: doc.nextTryAt !== null, job: job?.id ?? null };
  });

const oneAtATime = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('mech-design:review'))`);

/** 立即重新抓取一件没取全的，不等到自动重试的时间 */
export const refetchPatent = (db: Db, docId: string, handler: Handler) =>
  db.transaction(async (tx) => {
    await oneAtATime(tx);
    const [doc] = await tx.select({ ...patent, awaiting: patentDocuments.awaiting }).from(patentDocuments).where(eq(patentDocuments.docId, docId));
    if (!doc) return null;
    if (!doc.awaiting) throw new UserError('这一件没有要取的文本，请刷新页面');
    const sources = await tx.select({ pausedUntil: dataSources.pausedUntil }).from(dataSources).where(eq(dataSources.state, 'enabled'));
    if (!sources.length) throw new UserError('没有启用的数据源，请先在“专利抓取”的“数据源”里启用');
    if (sources.every((s) => s.pausedUntil && s.pausedUntil > new Date())) throw new UserError('数据源正在暂停，恢复后会自动重试');
    const [active] = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(ingestJobs.kind, 'retry'), eq(ingestJobs.request, doc.familyId), inArray(ingestJobs.state, ['queued', 'running'])));
    // 没到时间的，自动重试时会跳过
    const { rowCount } = await tx.update(pendingFetches).set({ nextTryAt: sql`now()` }).where(and(eq(pendingFetches.publication, doc.awaiting), sql`${pendingFetches.nextTryAt} > now()`));
    if ((active && !rowCount) || !(await requestJob(tx, 'retry', doc.familyId, doc.familyId, { reason: `${doc.awaiting} 没有取全`, by: handler.by, via: doc.parseState === 'not_fetched' ? '专利页' : '待处理' }))) throw new UserError('这个家族正在抓取，请等它结束后再试');
    await logHandled(tx, 'refetch', { target: docId, title: `${doc.awaiting} ${doc.title}` }, handler);
    return {};
  });

/** 给标不出部位的家族选定部位，随后由任务写入、发布并拆解 */
export const placeFamily = (db: Db, familyId: string, slots: string[], handler: Handler) =>
  db.transaction(async (tx) => {
    await oneAtATime(tx);
    const [family] = await tx.select().from(unplacedFamilies).where(eq(unplacedFamilies.familyId, familyId));
    if (!family) throw new UserError('这个家族已经处理过，请刷新页面');
    const [v] = await tx.select().from(domainVocabularies).where(eq(domainVocabularies.domainId, family.domainId));
    const wrong = slots.filter((s) => !v?.componentSlots.includes(s));
    if (wrong.length) throw new UserError(`没有部位 ${wrong.join('、')}，请刷新页面后重选`);
    const chosen = v!.componentSlots.filter((s) => slots.includes(s));
    const mine = and(inArray(ingestJobs.kind, ['fetch', 'upload']), eq(ingestJobs.request, family.request));
    if (await tx.$count(ingestJobs, and(mine, inArray(ingestJobs.state, ['queued', 'running', 'failed'])))) throw new UserError(`${family.request} 已有任务在处理，请在“专利抓取”或“文件上传”页查看`);
    // 由上传的原件得来的，仍用那份原件，不去网站上取
    const [from] = await tx.select({ kind: ingestJobs.kind, place: ingestJobs.place }).from(ingestJobs).where(and(mine, eq(ingestJobs.state, 'needs_slots'))).orderBy(desc(ingestJobs.id)).limit(1);
    const kind = from?.kind === 'upload' ? 'upload' : 'fetch';
    const { id } = await enqueueManualJob(tx, kind, family.request, { ...from?.place, domain: family.domainId, slots: chosen }, { reason: '选定了部位', by: handler.by, via: '待处理' });
    if (kind === 'upload' && from!.place.uploadId) await tx.update(uploadedFiles).set({ jobId: id }).where(eq(uploadedFiles.id, from!.place.uploadId));
    await logHandled(tx, 'slots', { target: familyId, title: `${family.request} ${family.title}`, detail: chosen.map((s) => v!.slotNames[s] ?? s).join('、') }, handler);
    return { jobId: id };
  });
