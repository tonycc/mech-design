// 抓取一个家族并写入 records/；自动重试没取全的

import {
  type Db, duePublications, finishJob, patentSources, settlePending, startJob, UserError, withFetchLock,
} from '@mech-design/server';
import { checkLibrary } from './check.ts';
import { type Crawl, crawlFamily, type Member } from './crawler.ts';
import { awaited, type Target, writeFamily } from './family-records.ts';
import { COMMON, type Family, type Library, readLibrary } from './library.ts';
import { cleanNumber, notMember } from './patent-number.ts';
import { type FetchTools, pageFetcher } from './sources/page-fetcher.ts';
import { importLibrary } from './sync-index.ts';

export interface FetchOptions {
  db: Db;
  /** 仓库所在目录 */
  root: string;
  tools?: FetchTools;
  /** 验收和测试用：这些公开号当作取不到 */
  pretendMissing?: string[];
  onMember?: (m: Member) => void;
  /** 即将改动 records/ 时调用，之后须发布 */
  onWrite?: () => void;
}
export interface FetchResult { state: 'done' | 'needs_slots'; familyId: string; crawl: Crawl; notes: string[] }

const localToday = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

/** 记录本来就不合格时不抓取：反正写不进去 */
function readGood(root: string): Library {
  const library = readLibrary(root);
  const errors = checkLibrary(library).filter((i) => i.level === 'error');
  if (errors.length) throw new UserError(`现有记录有 ${errors.length} 处不合格，请先改好：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
  return library;
}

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

/** 抓取本身已经出错时，记录失败不再盖掉原来的错误 */
const quietly = (work: Promise<unknown>) => work.catch(() => undefined);

/** 家族已在库里时补充和更新它；新家族须指明品类和部位，否则只列出成员，不写入 */
export async function fetchFamily(input: string, { db, root, tools, pretendMissing = [], onMember, onWrite }: FetchOptions, place: { domain?: string; slots?: string[] } = {}): Promise<FetchResult> {
  const number = cleanNumber(input);
  if (!number) throw new UserError(`“${input}”不像公开号。请填写带国家代码的公开号，如 US1234567B2；申请号查不了`);
  const pretend = new Set(pretendMissing.map((p) => cleanNumber(p) ?? p));
  if (pretend.has(number)) throw new UserError('输入的这一件取不到就列不出家族，请让其他成员取不到');
  return withFetchLock(db, async (alive) => {
    const library = readGood(root);
    const { domain, slots = [] } = place;
    if (domain === undefined ? slots.length : !slots.length) throw new UserError('品类和部位须一起指明');
    if (domain !== undefined) {
      const known = domain === COMMON ? undefined : library.vocabularies.get(domain);
      if (!known) throw new UserError(`没有品类 ${domain}`);
      const wrong = slots.filter((s) => !known.slots.has(s));
      if (wrong.length) throw new UserError(`${domain} 没有部位 ${wrong.join('、')}；可选：${known.componentSlots.map((s) => `${s.id}（${s.name}）`).join('、')}`);
    }
    const before = library.families.find((f) => holds(f, [number]));
    const packageId = before?.packageId ?? domain ?? COMMON;
    const jobId = await startJob(db, number, false);
    try {
      const request = pageFetcher({
        db, root, jobId, sources: await patentSources(db), reuse: true, pretendMissing: pretend, ...tools,
        rawDir: `${packageId === COMMON ? COMMON : `domains/${packageId}`}/raw/patents`,
      });
      const crawl = await crawlFamily(number, (...page) => { alive(); return request(...page); }, { stored: storedIn(library), ...(onMember ? { onMember } : {}) });
      if (!crawl.members.length) throw new UserError(`${number} 没有列出任何国家的专利`);
      const same = library.families.filter((f) => holds(f, crawl.members.flatMap((m) => m.publications), crawl.members.map((m) => m.docId)));
      if (same.length > 1) throw new UserError(`这个家族的成员分在库里的几个家族：${same.map((f) => f.record.family_id).join('、')}，请先合并`);
      const family = same[0];
      const familyId = family?.record.family_id ?? `FAM-${(crawl.seed ?? crawl.members[0]!).docId}`;
      const notes = hints(crawl);
      if (!family && !slots.length) {
        await finishJob(db, jobId, { state: 'needs_slots', familyId: null, notes });
        return { state: 'needs_slots', familyId, crawl, notes };
      }
      const target: Target = { packageId: family?.packageId ?? packageId, family, familyId, slots: domain !== undefined ? { [domain]: slots } : {} };
      const plan = writeFamily(root, crawl, target, localToday(), false, () => { alive(); onWrite?.(); });
      await settlePending(db, plan.settled);
      notes.push(...plan.notes);
      await finishJob(db, jobId, { state: 'done', familyId, notes });
      return { state: 'done', familyId, crawl, notes };
    } catch (e) {
      await quietly(finishJob(db, jobId, { state: 'failed', familyId: before?.record.family_id ?? null, notes: [(e as Error).message] }));
      throw e;
    }
  });
}

/** error 表示这个家族没有更新成功，过一会儿再试 */
export interface RetryResult { familyId: string; members: Member[]; notes: string[]; error?: string }

/** 重试没取到原文、解析失败和说明书不全的；all 为真时不管有没有到时间。一个家族出错不影响其他家族 */
export async function retryMissing({ db, root, tools, pretendMissing = [], onMember, onWrite }: FetchOptions, all = false): Promise<RetryResult[]> {
  const missingIn = (library: Library) => library.families.map((family) => ({ family, wanted: family.patents.flatMap((p) => awaited(p.record, p.text) ?? []) })).filter((x) => x.wanted.length);
  const due = async (wanted: string[]) => (all ? wanted : duePublications(db, wanted));
  // 没有要做的就不占用锁
  if (!(await due(missingIn(readLibrary(root)).flatMap((x) => x.wanted))).length) return [];
  return withFetchLock(db, async (alive) => {
    const results: RetryResult[] = [];
    const library = readGood(root);
    const sources = await patentSources(db);
    const now = new Set(await due(missingIn(library).flatMap((x) => x.wanted)));
    for (const { family, wanted } of missingIn(library)) {
      const starts = wanted.filter((p) => now.has(p));
      if (!starts.length) continue;
      const familyId = family.record.family_id;
      const jobId = await startJob(db, familyId, true);
      try {
        const request = pageFetcher({
          db, root, jobId, sources, reuse: false, pretendMissing: new Set(pretendMissing), ...tools,
          rawDir: `${family.packageId === COMMON ? COMMON : `domains/${family.packageId}`}/raw/patents`,
        });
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
        const plan = writeFamily(root, merged, { packageId: family.packageId, family, familyId, slots: {} }, localToday(), true, () => { alive(); onWrite?.(); });
        await settlePending(db, plan.settled);
        await finishJob(db, jobId, { state: 'done', familyId, notes: plan.notes });
        results.push({ familyId, members: merged.members, notes: plan.notes });
      } catch (e) {
        alive();
        const error = (e as Error).message;
        // 不推迟的话，每分钟都会重新请求
        await quietly(settlePending(db, { done: [], missing: starts.map((publication) => ({ publication, reason: error.split('\n')[0]!, transient: true })) }));
        await quietly(finishJob(db, jobId, { state: 'failed', familyId, notes: [error] }));
        results.push({ familyId, members: [], notes: [], error });
      }
    }
    return results;
  });
}

/** 重试并发布。unpublished 由调用方一直留着：写了记录却没能发布的，下次补上 */
export async function retryAndPublish(options: Omit<FetchOptions, 'onWrite'>, unpublished: { value: boolean }, all = false): Promise<{ results: RetryResult[]; published: boolean }> {
  const publish = async () => {
    if (!unpublished.value) return false;
    await importLibrary(options.db, readLibrary(options.root));
    unpublished.value = false;
    return true;
  };
  let results: RetryResult[];
  try {
    results = await retryMissing({ ...options, onWrite: () => { unpublished.value = true; } }, all);
  } catch (e) {
    // 出错前可能已写入一部分；发布也失败时留到下次，先报告原来的错误
    await quietly(publish());
    throw e;
  }
  return { results, published: await publish() };
}
