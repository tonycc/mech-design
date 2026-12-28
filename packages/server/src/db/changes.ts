// 待发布的改动和版本。改动先存在库里，发布时才写进知识库，见 wiki-compiler 的 publish-changes.ts

import { type ChangeKind, type ChangeOf, type RecordChange, recordHash, requiresApproval } from '@mech-design/shared';
import { and, asc, eq, getTableColumns, inArray, isNull, max, sql } from 'drizzle-orm';
import { type Db, UserError } from './client.ts';
import { recordChanges, releases } from './collection-schema.ts';
import { replaceDocumentTerm } from './documents.ts';
import type { Handler } from './overrides.ts';
import { designKnowledge, domainVocabularies, errorReports } from './schema.ts';
import { snapshot, type Tx } from './snapshot.ts';
import { describeSources } from './sources.ts';

const fields = {
  id: recordChanges.id, kind: recordChanges.kind, target: recordChanges.target, title: recordChanges.title, payload: recordChanges.payload, baseHash: recordChanges.baseHash,
  by: recordChanges.proposedBy, on: recordChanges.proposedOn,
};
const isPending = isNull(recordChanges.version);

/** 按提出的先后排列，发布时照此依次重做 */
export const pendingChanges = async (tx: Pick<Tx, 'select'>) => (await tx.select(fields).from(recordChanges).where(isPending).orderBy(asc(recordChanges.id))) as RecordChange[];

/** 一条设计知识待发布的更正和审定；审定总是针对更正后的内容 */
export async function pendingKnowledge(tx: Pick<Tx, 'select'>, recordId: string) {
  const own = (await pendingChanges(tx)).filter((c) => c.target === recordId);
  return { correction: own.find((c) => c.kind === 'correction'), approval: own.find((c) => c.kind === 'approval') };
}

/** 有没有人更正或审定过，不管发布了没有 */
export const hasChanges = async (db: Pick<Db, '$count'>, recordId: string) => (await db.$count(recordChanges, eq(recordChanges.target, recordId))) > 0;

const checksumOf = (changes: RecordChange[]) => recordHash(changes);
const currentVersion = async (tx: Pick<Tx, 'select'>) => (await tx.select({ version: max(releases.version) }).from(releases))[0]!.version ?? 0;

/** “发布更新”页：当前版本和待发布的改动。checksum 在确认发布时带回来 */
export const listChanges = (db: Db) =>
  snapshot(db, async (tx) => {
    const changes = await pendingChanges(tx);
    return { version: await currentVersion(tx), changes, checksum: checksumOf(changes) };
  });

/** 各条设计知识有没有待发布的更正和审定，以编号为键 */
export const listApprovals = (db: Db) =>
  snapshot(db, async (tx) => {
    const byRecord: Record<string, { corrected: boolean; approval: Handler | null }> = {};
    for (const c of await pendingChanges(tx)) {
      if (c.kind !== 'correction' && c.kind !== 'approval') continue;
      const own = (byRecord[c.target] ??= { corrected: false, approval: null });
      if (c.kind === 'approval') own.approval = { by: c.by, on: c.on };
      else own.corrected = true;
    }
    return byRecord;
  });

/** 供审定的整条内容，已套用待发布的更正；version 是这份内容的校验值，审定时带回来。没有这一条或不用审定的返回 null */
export const getApproval = (db: Db, recordId: string) =>
  snapshot(db, async (tx) => {
    const { searchText: _, ...fields } = getTableColumns(designKnowledge);
    const [row] = await describeSources(tx, await tx.select(fields).from(designKnowledge).where(eq(designKnowledge.recordId, recordId)));
    if (!row || !requiresApproval(row.kind)) return null;
    const { correction } = await pendingKnowledge(tx, recordId);
    if (correction && correction.baseHash !== row.contentHash) throw new UserError('更正以后，记录里的内容又变了。请平台负责人在“发布更新”页撤回原来的更正，重新更正后再审定');
    const terms = (await tx.select({ terms: domainVocabularies.structureTerms }).from(domainVocabularies)).flatMap((v) => v.terms);
    const related = row.relatedRecords.length ? await tx.select({ id: designKnowledge.recordId, statement: designKnowledge.statement }).from(designKnowledge).where(inArray(designKnowledge.recordId, row.relatedRecords)).orderBy(asc(designKnowledge.recordId)) : [];
    return {
      ...row,
      statement: correction?.payload.statement ?? row.statement,
      conditions: correction?.payload.conditions ?? row.conditions,
      corrected: Boolean(correction),
      version: correction?.payload.hash ?? row.contentHash,
      /** 结构方案含有、没有和不确定的用语 */
      structure: Object.entries(row.structureTerms ?? {}).map(([id, presence]) => ({ name: terms.find((t) => t.id === id)?.name ?? id, presence })),
      related,
    };
  });

/** 提出、撤回和发布互相排队。它们都占着抓取锁，这里防的是锁中途断开 */
export const lockChanges = (tx: Pick<Tx, 'execute'>) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('mech-design:changes'))`);

type NewChange<K extends ChangeKind> = Omit<ChangeOf<K>, 'id'>;
async function insertChange({ by, on, ...change }: NewChange<ChangeKind>, tx: Tx) {
  const { rowCount } = await tx.insert(recordChanges).values({ ...change, proposedBy: by, proposedOn: on }).onConflictDoNothing();
  if (!rowCount) throw new UserError(`“${change.title}”已经处理过，正等着发布，请刷新页面`);
}

/** 存下更正，替换同一条以前的更正，并接过它处理的报错；以前的审定不是针对现在的内容，作废。correctionId 是更正时所看的更正，期间撤回的不存。返回是否有审定作废 */
export async function saveCorrection(tx: Tx, change: NewChange<'correction'>, correctionId: number | undefined): Promise<boolean> {
  await lockChanges(tx);
  if ((await pendingKnowledge(tx, change.target)).correction?.id !== correctionId) throw new UserError('原来的更正刚刚撤回，没有保存。请刷新页面，核对后再更正');
  const replaced = (await tx.delete(recordChanges).where(and(isPending, inArray(recordChanges.kind, ['correction', 'approval']), eq(recordChanges.target, change.target))).returning(fields)) as RecordChange[];
  const reports = replaced.flatMap((c) => (c.kind === 'correction' ? c.payload.reports : []));
  await insertChange({ ...change, payload: { ...change.payload, reports: [...reports, ...change.payload.reports] } }, tx);
  return replaced.some((c) => c.kind === 'approval');
}
/** 存下审定；correctionId 是审定人所看的更正，期间换掉或撤回的不存 */
export const saveApproval = (db: Db, change: NewChange<'approval'>, correctionId: number | undefined) =>
  db.transaction(async (tx) => {
    await lockChanges(tx);
    if ((await pendingKnowledge(tx, change.target)).correction?.id !== correctionId) throw new UserError('内容已经变了，请刷新页面，看过现在的内容再审定');
    await insertChange(change, tx);
  });
export const saveTermChange = (db: Db, change: NewChange<'term'>) =>
  db.transaction(async (tx) => {
    await lockChanges(tx);
    await insertChange(change, tx);
  });
/** 存下采集记录，替换同一国家和部位还没有发布的 */
export const saveCoverageChange = (db: Db, change: NewChange<'coverage'>) =>
  db.transaction(async (tx) => {
    await lockChanges(tx);
    await tx.delete(recordChanges).where(and(isPending, eq(recordChanges.kind, 'coverage'), eq(recordChanges.target, change.target)));
    await insertChange(change, tx);
  });
/** 存下官方查册；replaced 是被替换的几项，期间撤回的不存，免得把撤回的又带回来 */
export const saveRegisterChange = (db: Db, changes: NewChange<'register'>[], replaced: number[]) =>
  db.transaction(async (tx) => {
    await lockChanges(tx);
    const { rowCount } = await tx.delete(recordChanges).where(and(isPending, inArray(recordChanges.id, replaced)));
    if (rowCount !== replaced.length) throw new UserError('待发布的改动刚刚变了，没有保存，请重试');
    for (const change of changes) await insertChange(change, tx);
  });

/** 存下恢复，替换同一条以前选的那一版。同一条另有待发布的改动时，两边会互相覆盖，不存 */
export const saveRestore = (db: Db, change: NewChange<'restore'>) =>
  db.transaction(async (tx) => {
    await lockChanges(tx);
    const others = (await pendingChanges(tx)).filter((c) => c.kind !== 'restore' && (c.target === change.target || (c.kind === 'register' && c.payload.docId === change.target)));
    if (others.length) throw new UserError('这一条另有待发布的改动，没有保存。请先在“发布更新”页发布或撤回');
    await tx.delete(recordChanges).where(and(isPending, eq(recordChanges.kind, 'restore'), eq(recordChanges.target, change.target)));
    await insertChange(change, tx);
  });

/** 撤回一条待发布的改动，没有这条时返回 null。撤回更正时，针对它的审定一并撤回，报错恢复为待处理 */
export const withdrawChange = (db: Db, id: number) =>
  db.transaction(async (tx) => {
    await lockChanges(tx);
    const [change] = (await tx.delete(recordChanges).where(and(isPending, eq(recordChanges.id, id))).returning(fields)) as RecordChange[];
    if (!change) {
      if (await tx.$count(recordChanges, eq(recordChanges.id, id))) throw new UserError('这项改动已经发布，不能撤回，请刷新页面');
      return null;
    }
    if (change.kind === 'correction') {
      await tx.delete(recordChanges).where(and(isPending, eq(recordChanges.kind, 'approval'), eq(recordChanges.target, change.target)));
      await tx.update(errorReports).set({ status: 'open', resolutionNote: null, resolvedBy: null, resolvedOn: null }).where(and(inArray(errorReports.id, change.payload.reports), eq(errorReports.status, 'corrected_pending')));
    }
    return {};
  });

/** 核对清单仍是页面上看到的那一份，不混进后来的改动 */
export function mustMatch(changes: RecordChange[], checksum: string): void {
  if (checksumOf(changes) !== checksum) throw new UserError('待发布的改动刚刚变了，没有发布。请刷新页面，核对后再发布');
}
/** 版本加一，把这些改动记到新版本下，相关报错标为已更正；与发布同成同败 */
export async function releaseChanges(tx: Tx, checksum: string, { by }: Handler): Promise<{ version: number }> {
  await lockChanges(tx);
  const changes = await pendingChanges(tx);
  mustMatch(changes, checksum);
  const version = (await currentVersion(tx)) + 1;
  const ids = changes.map((c) => c.id);
  await tx.insert(releases).values({ version, publishedBy: by });
  await tx.update(recordChanges).set({ version }).where(inArray(recordChanges.id, ids));
  // 设计知识的记录里没有用语，文档的对应关系在采集库里，一起换
  const terms = (await tx.select({ terms: domainVocabularies.structureTerms }).from(domainVocabularies)).flatMap((v) => v.terms);
  for (const c of changes) {
    const into = c.kind === 'term' && c.payload.into ? terms.find((t) => t.id === c.payload.into!.id) : undefined;
    if (into) await replaceDocumentTerm(tx, c.target, { id: into.id, kind: into.kind, name: into.name });
  }
  const reports = changes.flatMap((c) => (c.kind === 'correction' ? c.payload.reports : []));
  if (reports.length) await tx.update(errorReports).set({ status: 'corrected' }).where(and(inArray(errorReports.id, reports), eq(errorReports.status, 'corrected_pending')));
  return { version };
}
