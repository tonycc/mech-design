// 抓取一个家族并写入知识库；自动重试没取全的

import {
  type Db, duePublications, type Job, patentSources, settlePending, UserError,
} from '@mech-design/server';
import { type Crawl, crawlFamily, type FetchedPage, type GetPage, type Member } from './crawler.ts';
import { checkStatus } from './legal-status.ts';
import { loadGood, type Place, writeRecords } from './commit-records.ts';
import { awaited, type Plan, writeFamily } from './family-records.ts';
import type { Family, Library } from './library.ts';
import { readPageFacts } from './patent-page.ts';
import { cleanNumber, notMember, pageLanguages } from './patent-number.ts';
import type { Changes } from './records.ts';
import { type FetchTools, pageFetcher } from './sources/page-fetcher.ts';
import { isWaiting } from './split-family.ts';

/** 正在运行的任务。alive 在每次取页和写入前确认还占着抓取锁 */
export interface HeldJob { job: Pick<Job, 'id' | 'since'>; alive: () => void }
export interface FetchOptions {
  db: Db;
  /** 原件所在的目录 */
  root: string;
  tools?: FetchTools;
  /** 验收和测试用：这些公开号当作取不到 */
  pretendMissing?: string[];
  onMember?: (m: Member) => void;
  /** 写入记录以后调用 */
  onWrite?: () => void;
}
export interface FetchResult { familyId: string; crawl: Crawl; notes: string[]; /** 这次才有原文、等待拆解的专利编号 */ fetched: string[] }

export const localToday = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

/** 按公开号找库里的那一件 */
const storedIn = (library: Library) => new Map(library.families.flatMap((f) => f.patents).flatMap(({ record }) => record.publications.map((p) => [p, { docId: record.doc_id, publications: record.publications }] as const)));
const holds = (f: Family, publications: readonly string[], ids: readonly string[] = []) =>
  f.patents.some(({ record }) => ids.includes(record.doc_id) || record.publications.some((x) => publications.includes(x)));

/** 国际申请和译本的提示、共用优先权的提示 */
function hints(crawl: Crawl): string[] {
  const byReason = new Map<string, Crawl['excluded']>();
  for (const e of crawl.excluded) byReason.set(e.reason, [...(byReason.get(e.reason) ?? []), e]);
  return [
    ...[...byReason].map(([reason, list]) => `${list.map((e) => e.publication).join('、')}：${reason}`),
    ...(crawl.misplaced.length ? [`${crawl.misplaced.join('、')}：有页面把它列在另一件专利名下，没有合并`] : []),
    ...(crawl.sharedPriority.length ? [`${crawl.sharedPriority.join('、')}：与本家族共用优先权，但不是同族，没有收入；需要时请单独抓取`] : []),
  ];
}

/** 任务本身已经出错时，后续记录失败不再盖掉原来的错误 */
const quietly = (work: Promise<unknown>) => work.catch(() => undefined);

/** 写入一个家族的改动。library 是算出改动时读到的 */
export const storer = (place: Place, library: Library, { job, alive }: HeldJob, onWrite?: () => void) => async (changes: Changes) => {
  await writeRecords({ ...place, alive }, library, changes, { action: '抓取', jobId: job.id });
  onWrite?.();
};

/** 写入后才有原文的；原来就等着拆解的不算 */
export function newlyFetched(plan: Plan, family: Family | undefined): string[] {
  const before = new Set((family?.patents ?? []).filter(isWaiting).map((p) => p.record.effective_publication));
  return [...plan.records].filter(([, r]) => isWaiting(r) && !before.has(r.record.effective_publication)).map(([id]) => id);
}
/** 顺带比对公开源的法律状态 */
async function checkStatuses(db: Db, crawl: Crawl, plan: Plan): Promise<void> {
  for (const [m, docId] of plan.stored) {
    const stored = plan.records.get(docId);
    if (stored && m.page) await checkStatus(db, stored.record, m.facts?.status, localToday());
  }
}

/** 检查输入，返回整理后的公开号 */
export function checkRequest(input: string): string {
  const number = cleanNumber(input);
  if (!number) throw new UserError(`“${input}”不像公开号。请填写带国家代码的公开号，如 US1234567B2；申请号查不了`);
  return number;
}

/** 取到整个家族后写入。已在库里的补充和更新它 */
export async function fetchFamily(input: string, { db, root, tools, pretendMissing = [], onMember, onWrite }: FetchOptions, { job, alive }: HeldJob): Promise<FetchResult> {
  const library = await loadGood({ db, root });
  const number = checkRequest(input);
  const pretend = new Set(pretendMissing.map((p) => cleanNumber(p) ?? p));
  if (pretend.has(number)) throw new UserError('输入的这一件取不到就列不出家族，请让其他成员取不到');
  const request = pageFetcher({
    db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: pretend, ...tools,
  });
  const crawl = await crawlFamily(number, (...page) => { alive(); return request(...page); }, { stored: storedIn(library), ...(onMember ? { onMember } : {}) });
  if (!crawl.members.length) throw new UserError(`${number} 没有列出任何国家的专利`);
  const same = library.families.filter((f) => holds(f, crawl.members.flatMap((m) => m.publications), crawl.members.map((m) => m.docId)));
  if (same.length > 1) throw new UserError(`这个家族的成员分在库里的几个家族：${same.map((f) => f.record.family_id).join('、')}，请先合并`);
  const family = same[0];
  const familyId = family?.record.family_id ?? `FAM-${(crawl.seed ?? crawl.members[0]!).docId}`;
  const plan = await writeFamily(library, crawl, { family, familyId }, localToday(), false, storer({ db, root }, library, { job, alive }, onWrite));
  await settlePending(db, plan.settled);
  await checkStatuses(db, crawl, plan);
  return { familyId, crawl, notes: [...hints(crawl), ...plan.notes], fetched: newlyFetched(plan, family) };
}

/** 每个家族还缺哪些文本 */
export const missingIn = (library: Library) => library.families.map((family) => ({ family, wanted: family.patents.flatMap((p) => awaited(p.record, p.text) ?? []) })).filter((x) => x.wanted.length);

export interface RetryResult { members: Member[]; notes: string[]; /** 这次才有原文、等待拆解的专利编号 */ fetched: string[] }
/** 重试一个家族里没取到原文、解析失败和说明书不全的；all 为真时不管有没有到时间。出错时推迟，过一会儿再试 */
export async function retryFamily(familyId: string, { db, root, tools, pretendMissing = [], onMember, onWrite }: FetchOptions, { job, alive }: HeldJob, all = false): Promise<RetryResult> {
  const library = await loadGood({ db, root });
  const { family, wanted } = missingIn(library).find((x) => x.family.record.family_id === familyId) ?? {};
  if (!family || !wanted) return { members: [], notes: [], fetched: [] };
  const starts = all ? wanted : await duePublications(db, wanted);
  if (!starts.length) return { members: [], notes: [], fetched: [] };
  try {
    const request = pageFetcher({ db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: new Set(pretendMissing), ...tools });
    const known = new Map(family.patents.flatMap(({ record }) => record.publications.map((p) => [p, record.doc_id] as const)));
    const merged: Crawl = { seed: undefined, members: [], excluded: [], sharedPriority: [], misplaced: [], relations: new Map() };
    for (const start of starts) {
      // 前面取到的同一申请已经包含它
      if (merged.members.some((m) => m.outcome !== 'not_fetched' && m.publications.includes(start))) continue;
      // 取到后从它的页面继续查找，可能带出新的分案
      const crawl = await crawlFamily(start, (...page) => { alive(); return request(...page); }, { known, stored: storedIn(library), retry: true, ...(onMember ? { onMember } : {}) });
      for (const m of crawl.members) {
        merged.members = [...merged.members.filter((x) => x.docId !== m.docId && !x.publications.some((p) => m.publications.includes(p))), m];
        for (const p of m.publications) known.set(p, m.docId);
      }
      for (const [id, r] of crawl.relations) merged.relations.set(id, r);
      merged.excluded.push(...crawl.excluded.filter((e) => notMember(e.publication)?.kind === 'pct'));
    }
    const plan = await writeFamily(library, merged, { family, familyId }, localToday(), true, storer({ db, root }, library, { job, alive }, onWrite));
    await settlePending(db, plan.settled);
    await checkStatuses(db, merged, plan);
    return { members: merged.members, notes: plan.notes, fetched: newlyFetched(plan, family) };
  } catch (e) {
    alive();
    // 不推迟的话，会接着重新请求
    await quietly(settlePending(db, { done: [], missing: starts.map((publication) => ({ publication, reason: (e as Error).message.split('\n')[0]!, transient: true })) }));
    throw e;
  }
}

/** 与抓取一样依次试各数据源、各语言的页面 */
async function anyPage(request: GetPage, publication: string): Promise<FetchedPage | { problem: string }> {
  const reasons = new Set<string>();
  for (let source = 0; ; source++) {
    for (const language of pageLanguages(publication)) {
      const page = await request(publication, language, source);
      if (!page) return { problem: [...reasons].join('；') || '没有取到' };
      if ('html' in page) return page;
      reasons.add(page.reason);
    }
  }
}

/** 复查一个家族各件的公开源法律状态。没有原文的由自动重试去取，已查册失效的不再查 */
export async function checkFamilyStatus(familyId: string, { db, root, tools, pretendMissing = [] }: FetchOptions, { job, alive }: HeldJob, onResult: (docId: string, outcome: { changed: string } | { problem: string }) => void): Promise<{ checked: number; failed: number }> {
  const family = (await loadGood({ db, root })).families.find((f) => f.record.family_id === familyId);
  const patents = (family?.patents ?? []).filter(({ record }) => record.parse_state !== 'not_fetched' && !record.rights.every((r) => r.status_light === 'WHITE'));
  if (!family || !patents.length) return { checked: 0, failed: 0 };
  const request = pageFetcher({ db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: new Set(pretendMissing), ...tools });
  let failed = 0;
  for (const { record } of patents) {
    alive();
    const page = await anyPage(request, record.effective_publication);
    if ('problem' in page) {
      failed++;
      onResult(record.doc_id, page);
      continue;
    }
    const latest = readPageFacts(page.html).status;
    const from = await checkStatus(db, record, latest, localToday());
    if (from !== null) onResult(record.doc_id, { changed: `公开源由 ${from} 变为 ${latest}` });
  }
  return { checked: patents.length - failed, failed };
}
