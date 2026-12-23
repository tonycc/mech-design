// 抓取一个家族并写入 records/；自动重试没取全的

import {
  type Db, duePublications, finishJob, patentSources, settlePending, startJob, UserError, withFetchLock,
} from '@mech-design/server';
import { checkLibrary } from './check.ts';
import { type Crawl, crawlFamily, type Member } from './crawler.ts';
import { applyChanges, planFamily, type Target } from './family-records.ts';
import { COMMON, type Family, type Library, readLibrary } from './library.ts';
import { cleanNumber, notMember } from './patent-number.ts';
import { type FetchTools, pageFetcher } from './sources/page-fetcher.ts';

export interface FetchOptions {
  db: Db;
  /** 仓库所在目录 */
  root: string;
  tools?: FetchTools;
  /** 验收和测试用：这些公开号当作取不到 */
  pretendMissing?: string[];
  onMember?: (m: Member) => void;
}
export interface FetchResult { state: 'done' | 'needs_slots'; familyId: string; crawl: Crawl; notes: string[]; changed: boolean }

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

const isIncomplete = (p: Family['patents'][number]) => p.record.parse_state === 'not_fetched' || p.record.parse_state === 'failed' || Boolean(p.text.description_incomplete);
const holds = (f: Family, publications: readonly string[], ids: readonly string[] = []) =>
  f.patents.some(({ record }) => ids.includes(record.doc_id) || record.publications.some((x) => publications.includes(x)));

/** 国际申请和译本的提示、共用优先权的提示 */
function hints(crawl: Crawl): string[] {
  const byReason = new Map<string, Crawl['excluded']>();
  for (const e of crawl.excluded) byReason.set(e.reason, [...(byReason.get(e.reason) ?? []), e]);
  return [
    ...[...byReason].map(([reason, list]) => `${list.map((e) => e.publication).join('、')}：${reason}`),
    ...(crawl.sharedPriority.length ? [`${crawl.sharedPriority.join('、')}：与本家族共用优先权，但不是同族，没有收入；需要时请单独抓取`] : []),
  ];
}

const settle = (db: Db, members: Member[]) => settlePending(db, {
  done: members.filter((m) => m.outcome === 'complete').flatMap((m) => m.publications),
  missing: members.filter((m) => m.outcome !== 'complete').map((m) => ({ publication: m.effective, reason: m.problems.join('；') || '没有取到', transient: m.transient })),
});

/** 家族已在库里时补充和更新它；新家族须指明品类和部位，否则只列出成员，不写入 */
export async function fetchFamily(input: string, { db, root, tools, pretendMissing = [], onMember }: FetchOptions, place: { domain?: string; slots?: string[] } = {}): Promise<FetchResult> {
  const number = cleanNumber(input);
  if (!number) throw new UserError(`“${input}”不像公开号。请填写带国家代码的公开号，如 US1234567B2；申请号查不了`);
  const pretend = new Set(pretendMissing.map((p) => cleanNumber(p) ?? p));
  if (pretend.has(number)) throw new UserError('输入的这一件取不到就列不出家族，请让其他成员取不到');
  return withFetchLock(db, async () => {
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
      const getPage = pageFetcher({
        db, root, jobId, sources: await patentSources(db), reuse: true, pretendMissing: pretend, ...tools,
        rawDir: `${packageId === COMMON ? COMMON : `domains/${packageId}`}/raw/patents`,
      });
      const crawl = await crawlFamily(number, getPage, onMember ? { onMember } : {});
      if (!crawl.members.length) throw new UserError(`${number} 没有列出任何国家的专利`);
      const same = library.families.filter((f) => holds(f, crawl.members.flatMap((m) => m.publications), crawl.members.map((m) => m.docId)));
      if (same.length > 1) throw new UserError(`这个家族的成员分在库里的几个家族：${same.map((f) => f.record.family_id).join('、')}，请先合并`);
      const family = same[0];
      const familyId = family?.record.family_id ?? `FAM-${(crawl.seed ?? crawl.members[0]!).docId}`;
      const notes = hints(crawl);
      if (!family && !slots.length) {
        await finishJob(db, jobId, { state: 'needs_slots', familyId: null, notes });
        return { state: 'needs_slots', familyId, crawl, notes, changed: false };
      }
      const target: Target = { packageId: family?.packageId ?? packageId, family, familyId, slots: domain !== undefined ? { [domain]: slots } : {} };
      const plan = planFamily(root, crawl, target, localToday(), false);
      applyChanges(root, plan.changes);
      await settle(db, crawl.members);
      notes.push(...plan.notes);
      await finishJob(db, jobId, { state: 'done', familyId, notes });
      return { state: 'done', familyId, crawl, notes, changed: plan.changes.size > 0 };
    } catch (e) {
      await finishJob(db, jobId, { state: 'failed', familyId: before?.record.family_id ?? null, notes: [(e as Error).message] });
      throw e;
    }
  });
}

/** 重试没取到原文、解析失败和说明书不全的；all 为真时不管有没有到时间。返回有变化的家族 */
export async function retryMissing({ db, root, tools, pretendMissing = [], onMember }: FetchOptions, all = false): Promise<{ familyId: string; members: Member[]; notes: string[]; changed: boolean }[]> {
  const missingIn = (library: Library) => library.families.map((family) => ({ family, wanted: family.patents.filter(isIncomplete).map((p) => p.record.effective_publication) })).filter((x) => x.wanted.length);
  const due = async (wanted: string[]) => (all ? wanted : duePublications(db, wanted));
  // 没有要做的就不占用锁
  if (!(await due(missingIn(readLibrary(root)).flatMap((x) => x.wanted))).length) return [];
  return withFetchLock(db, async () => {
    const results = [];
    const library = readGood(root);
    const now = new Set(await due(missingIn(library).flatMap((x) => x.wanted)));
    for (const { family, wanted } of missingIn(library)) {
      const starts = wanted.filter((p) => now.has(p));
      if (!starts.length) continue;
      const familyId = family.record.family_id;
      const jobId = await startJob(db, familyId, true);
      try {
        const getPage = pageFetcher({
          db, root, jobId, sources: await patentSources(db), reuse: false, pretendMissing: new Set(pretendMissing), ...tools,
          rawDir: `${family.packageId === COMMON ? COMMON : `domains/${family.packageId}`}/raw/patents`,
        });
        const known = new Map(family.patents.flatMap(({ record }) => record.publications.map((p) => [p, record.doc_id] as const)));
        const merged: Crawl = { seed: undefined, members: [], excluded: [], sharedPriority: [], relations: new Map() };
        for (const start of starts) {
          // 前面取到的同一申请已经包含它
          if (merged.members.some((m) => m.outcome !== 'not_fetched' && m.publications.includes(start))) continue;
          // 取到后从它的页面继续查找，可能带出新的分案
          const crawl = await crawlFamily(start, getPage, { known, retry: true, ...(onMember ? { onMember } : {}) });
          for (const m of crawl.members) {
            merged.members = [...merged.members.filter((x) => x.docId !== m.docId && !x.publications.some((p) => m.publications.includes(p))), m];
            for (const p of m.publications) known.set(p, m.docId);
          }
          for (const [id, r] of crawl.relations) merged.relations.set(id, r);
          merged.excluded.push(...crawl.excluded.filter((e) => notMember(e.publication)?.kind === 'pct'));
        }
        const plan = planFamily(root, merged, { packageId: family.packageId, family, familyId, slots: {} }, localToday(), true);
        applyChanges(root, plan.changes);
        await settle(db, merged.members);
        await finishJob(db, jobId, { state: 'done', familyId, notes: plan.notes });
        results.push({ familyId, members: merged.members, notes: plan.notes, changed: plan.changes.size > 0 });
      } catch (e) {
        await finishJob(db, jobId, { state: 'failed', familyId, notes: [(e as Error).message] });
        throw e;
      }
    }
    return results;
  });
}
