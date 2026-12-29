// 抓取一个家族并写入知识库；自动重试没取全的

import {
  clearUnplaced, type Db, duePublications, holdUnplaced, type Job, ModelCallError, patentSources, settlePending, UserError,
} from '@mech-design/server';
import { type Crawl, crawlFamily, type FetchedPage, type GetPage, type Member } from './crawler.ts';
import { checkStatus } from './legal-status.ts';
import { loadGood, type Place, writeRecords } from './commit-records.ts';
import { awaited, byTitle, type Plan, planFamily, type Target, writeFamily } from './family-records.ts';
import { COMMON, type Family, type Library } from './library.ts';
import { readPageFacts } from './patent-page.ts';
import { cleanNumber, notMember, pageLanguages } from './patent-number.ts';
import type { Changes } from './records.ts';
import { type FetchTools, pageFetcher } from './sources/page-fetcher.ts';
import { chooseSlots } from './split-claims.ts';
import { callErrorCounter, isWaiting, modelAsk, type SplitTools, wordsFor } from './split-family.ts';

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
  /** 开始标注部位时调用 */
  onPlace?: () => void;
  /** 新家族没有指明部位时，由模型标注；技术特征由调用方写入后再拆 */
  split?: SplitTools;
}
/** needs_slots 没有指明品类，只列出成员；unplaced 是没有部位，已列入待处理。两种都没有写入 */
export interface FetchResult { state: 'done' | 'needs_slots' | 'unplaced'; familyId: string; crawl: Crawl; notes: string[]; /** 这次才有原文、等待拆解的专利编号 */ fetched: string[] }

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

export const rawDirOf = (packageId: string) => `${packageId === COMMON ? COMMON : `domains/${packageId}`}/raw/patents`;
/** 写入后才有原文的；原来就等着拆解的不算 */
export function newlyFetched(plan: Plan, family: Family | undefined): string[] {
  const before = new Set((family?.patents ?? []).filter(isWaiting).map((p) => p.record.effective_publication));
  return [...plan.records].filter(([, r]) => isWaiting(r) && !before.has(r.record.effective_publication)).map(([id]) => id);
}
const LANGUAGES = ['en', 'zh'];
/** 逐件标注新家族的部位，标出一处就够写入；其余的在拆解时补标 */
export async function placeNewFamily(
  { db, split, onPlace }: { db: Db; split?: SplitTools | undefined; onPlace?: (() => void) | undefined },
  library: Library,
  packageId: string,
  records: Plan['records'],
  title: string,
  alive: () => void,
): Promise<{ docId: string; slots: string[]; checked: string[] } | { title: string; reason: string; claim: { text: string; language: string } | null }> {
  const waiting = [...records].filter(([, r]) => isWaiting(r));
  onPlace?.();
  if (!waiting.length) return { title, reason: '没有可供标注的权利要求', claim: null };
  const again = '家族还没有写入。排除问题后重试，不会重新抓取';
  let problem = '';
  try {
    const { ask } = await modelAsk(db, split!, alive);
    const errors = callErrorCounter();
    for (const [docId, { text }] of waiting) {
      try {
        const { slots: chosen, slotsChecked = [], slotProblem } = await chooseSlots({ title, text: text!, words: wordsFor(library, packageId, []), ask, onStep: (message) => split!.onStep?.(docId, message) });
        if (chosen?.length) return { docId, slots: chosen, checked: slotsChecked };
        problem ||= slotProblem ?? '';
        errors.reset();
      } catch (e) {
        if (!(e instanceof ModelCallError)) throw e;
        problem = e.message;
        if (errors.stop(e)) break;
      }
    }
  } catch (e) {
    throw e instanceof UserError ? new UserError(`${e.message}\n${again}`) : e;
  }
  // 有的没有标完，不能说标不出
  if (problem) throw new UserError(`标注部位没有完成：${problem}\n${again}`);
  // 选部位的人先看中文或英文的
  const [, { record, text }] = waiting.sort(([, a], [, b]) => LANGUAGES.indexOf(b.record.text_language) - LANGUAGES.indexOf(a.record.text_language))[0]!;
  const claim = text!.claims.find((c) => c.kind === 'independent') ?? text!.claims[0]!;
  return { title, reason: '整个家族都标不出部位', claim: { text: claim.text, language: record.text_language } };
}
/** 顺带比对公开源的法律状态 */
async function checkStatuses(db: Db, crawl: Crawl, plan: Plan): Promise<void> {
  for (const [m, docId] of plan.stored) {
    const stored = plan.records.get(docId);
    if (stored && m.page) await checkStatus(db, stored.record, m.facts?.status, localToday());
  }
}

/** 检查输入，返回整理后的公开号 */
export function checkRequest(library: Library, input: string, { domain, slots = [] }: { domain?: string; slots?: string[] }): string {
  const number = cleanNumber(input);
  if (!number) throw new UserError(`“${input}”不像公开号。请填写带国家代码的公开号，如 US1234567B2；申请号查不了`);
  if (domain === undefined && slots.length) throw new UserError('指明部位时，须同时指明品类');
  if (domain !== undefined) {
    const known = domain === COMMON ? undefined : library.vocabularies.get(domain);
    if (!known) throw new UserError(`没有品类 ${domain}`);
    const wrong = slots.filter((s) => !known.slots.has(s));
    if (wrong.length) throw new UserError(`${domain} 没有部位 ${wrong.join('、')}；可选：${known.componentSlots.map((s) => `${s.id}（${s.name}）`).join('、')}`);
  }
  return number;
}

/** 家族已在库里时补充和更新它。新家族须指明品类，否则只列出成员；没有指明部位的由模型标注，标不出的不写入，列入待处理 */
export async function fetchFamily(input: string, { db, root, tools, pretendMissing = [], onMember, onWrite, onPlace, split }: FetchOptions, place: { domain?: string; slots?: string[] }, { job, alive }: HeldJob): Promise<FetchResult> {
  const library = await loadGood({ db, root });
  const number = checkRequest(library, input, place);
  const { domain, slots = [] } = place;
  const pretend = new Set(pretendMissing.map((p) => cleanNumber(p) ?? p));
  if (pretend.has(number)) throw new UserError('输入的这一件取不到就列不出家族，请让其他成员取不到');
  const packageId = library.families.find((f) => holds(f, [number]))?.packageId ?? domain ?? COMMON;
  const request = pageFetcher({
    db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: pretend, ...tools, rawDir: rawDirOf(packageId),
  });
  const crawl = await crawlFamily(number, (...page) => { alive(); return request(...page); }, { stored: storedIn(library), ...(onMember ? { onMember } : {}) });
  if (!crawl.members.length) throw new UserError(`${number} 没有列出任何国家的专利`);
  const same = library.families.filter((f) => holds(f, crawl.members.flatMap((m) => m.publications), crawl.members.map((m) => m.docId)));
  if (same.length > 1) throw new UserError(`这个家族的成员分在库里的几个家族：${same.map((f) => f.record.family_id).join('、')}，请先合并`);
  const family = same[0];
  const familyId = family?.record.family_id ?? `FAM-${(crawl.seed ?? crawl.members[0]!).docId}`;
  const notes = hints(crawl);
  if (family && domain !== undefined && !slots.length) notes.push('家族已在库里，没有重新标注部位；要增加部位请加 --slots');
  if (!family && domain === undefined) {
    return { state: 'needs_slots', familyId, crawl, notes, fetched: [] };
  }
  const target: Target = { packageId: family?.packageId ?? packageId, family, familyId, slots: domain !== undefined && slots.length ? { [domain]: slots } : {} };
  const publications = crawl.members.flatMap((m) => m.publications);
  if (!family && !slots.length) {
    if (!split) throw new UserError('新家族没有指明部位');
    const found = await placeNewFamily({ db, split, onPlace }, library, packageId, planFamily(library, crawl, target, localToday(), false).records, byTitle(crawl.members)[0]?.facts?.title ?? familyId, alive);
    if ('reason' in found) {
      await holdUnplaced(db, { familyId, domainId: packageId, title: found.title, request: number, publications, reason: found.reason, claim: found.claim });
      return { state: 'unplaced', familyId, crawl, notes: [...notes, found.reason], fetched: [] };
    }
    target.docSlots = new Map([[found.docId, { domain: packageId, slots: found.slots, checked: found.checked }]]);
  }
  const plan = await writeFamily(library, crawl, target, localToday(), false, storer({ db, root }, library, { job, alive }, onWrite));
  await clearUnplaced(db, publications);
  await settlePending(db, plan.settled);
  notes.push(...plan.notes);
  await checkStatuses(db, crawl, plan);
  return { state: 'done', familyId, crawl, notes, fetched: newlyFetched(plan, family) };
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
    const request = pageFetcher({ db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: new Set(pretendMissing), ...tools, rawDir: rawDirOf(family.packageId) });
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
    const plan = await writeFamily(library, merged, { packageId: family.packageId, family, familyId, slots: {} }, localToday(), true, storer({ db, root }, library, { job, alive }, onWrite));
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
  const request = pageFetcher({ db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: new Set(pretendMissing), ...tools, rawDir: rawDirOf(family.packageId) });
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
