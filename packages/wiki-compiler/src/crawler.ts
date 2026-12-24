// 从一个专利号出发列出整个家族，逐件取原文。只决定取哪些、怎么归并；请求、限速和重试由 sources/ 负责

import { UserError } from '@mech-design/server';
import type { PatentText } from '@mech-design/shared';
import { type PageFacts, type PageRow, readPageFacts, readPatentPage } from './patent-page.ts';
import { chooseEffective, docIdOf, grantStateOf, isNotice, kindOf, notMember, numberKey, officeOf, pageLanguages } from './patent-number.ts';

export interface FetchedPage { html: string; url: string; rawFile: string }
/** transient 的失败过一会儿可能就好；其他的短期内重试没有用 */
export interface FetchFailure { reason: string; transient: boolean }
/** 从第几个数据源取一页；没有这个数据源时返回 null */
export type GetPage = (publication: string, language: string, source: number) => Promise<FetchedPage | FetchFailure | null>;

export interface Member {
  docId: string;
  publications: string[];
  effective: string;
  /** complete：全部取到；no_description：说明书不全；failed：取到了但权利要求解析不出；not_fetched：没有取到原文 */
  outcome: 'complete' | 'no_description' | 'failed' | 'not_fetched';
  text: PatentText | undefined;
  language: string;
  page: FetchedPage | undefined;
  facts: PageFacts | undefined;
  url: string | undefined;
  problems: string[];
  transient: boolean;
}

/** 库里的一件 */
export interface Stored { docId: string; publications: readonly string[] }

export interface Crawl {
  /** 输入的那一件；输入国际申请或译本时为空 */
  seed: Member | undefined;
  members: Member[];
  /** 不单独成件的文本 */
  excluded: { publication: string; reason: string }[];
  /** 与家族共用优先权，但不在同族清单和母案、分案关系里 */
  sharedPriority: string[];
  /** 页面把它列在别的专利名下，没有合并 */
  misplaced: string[];
  /** 各件的母案，只含公开源给出了的 */
  relations: Map<string, { parent: string; type: string; outside_family?: 'unpublished' | 'provisional' | 'pct' }[]>;
}

/** 一个家族最多收多少件；再多往往是查找范围出了问题 */
export const MEMBER_LIMIT = 150;

type Best = Pick<Member, 'outcome' | 'text' | 'language' | 'page' | 'facts' | 'problems' | 'transient'>;
const RANK = { complete: 0, no_description: 1, failed: 2, not_fetched: 3 };
const isPage = (r: FetchedPage | FetchFailure): r is FetchedPage => 'html' in r;

/** 读一页并判断能用到什么程度：权利要求取准了就能用，说明书不全的只留原文并标明 */
export function readText(html: string, docId: string, publication: string): Pick<Member, 'outcome' | 'text' | 'problems'> & { wrongPage: boolean } {
  const { text, issues } = readPatentPage(html, docId, publication);
  // 再审证书上的权利要求不全，读得出来也不能用
  if (isNotice(publication)) issues.push({ part: 'original', message: '只有更正页、再审证书或登记号，没有授权文本' });
  // 外观设计本来就可能没有权利要求和说明书
  const real = issues.filter((x) => !(kindOf(publication).startsWith('S') && (x.message === '原件里没有权利要求' || x.message === '原件里没有说明书')));
  const has = (...parts: string[]) => real.some((x) => parts.includes(x.part));
  const outcome = has('page', 'original') ? 'not_fetched' : has('claims') ? 'failed' : has('description') ? 'no_description' : 'complete';
  if (outcome === 'no_description') {
    text.description_incomplete = true;
    // 整段是译文的一个字也不留
    if (real.some((x) => x.part === 'description' && /机器翻译/.test(x.message))) text.description = '';
  }
  return { outcome, text: outcome === 'complete' || outcome === 'no_description' ? text : undefined, problems: real.map((x) => x.message), wrongPage: has('page') };
}

/** known 是已入库的文本与所属专利编号，不再抓取；stored 按公开号找库里的那一件。retry 时 start 取不到也不算错，照样列为没取到 */
export async function crawlFamily(start: string, getPage: GetPage, options: { known?: ReadonlyMap<string, string>; stored?: ReadonlyMap<string, Stored>; retry?: boolean; onMember?: (m: Member) => void } = {}): Promise<Crawl> {
  const covered = new Map(options.known);
  const members = new Map<string, Member>();
  const failed = new Map<string, Best>();
  const excluded = new Map<string, string>();
  const applications = new Map<string, string>();
  const shared = new Set<string>();
  const queue = new Set<string>();
  /** 误列的公开号 → 列出它的那一件 */
  const misplaced = new Map<string, string>();

  const learn = (facts: PageFacts) => {
    for (const r of [...facts.others, ...facts.priorities, ...facts.parents, ...facts.children]) if (r.application && r.publication) applications.set(r.publication, docIdOf(r.application));
    for (const { publication } of [...facts.family, ...facts.parents, ...facts.children]) {
      if (!publication) continue;
      const not = notMember(publication);
      if (not) excluded.set(publication, not.reason);
      else queue.add(publication);
    }
    for (const { publication } of facts.priorities) if (publication && !notMember(publication)) shared.add(publication);
  };

  /** 逐个语言、逐个数据源试，直到取全；都不全就用最好的一份 */
  const fetchText = async (publication: string): Promise<Best> => {
    let best: Best = { outcome: 'not_fetched', text: undefined, language: pageLanguages(publication)[0]!, page: undefined, facts: undefined, problems: [], transient: false };
    let transient = false;
    const reasons = new Set<string>();
    for (let source = 0; ; source++) {
      const languages = pageLanguages(publication);
      for (let i = 0; i < languages.length; i++) {
        const got = await getPage(publication, languages[i]!, source);
        if (!got) return best.outcome === 'not_fetched' ? { ...best, problems: [...reasons], transient } : { ...best, transient };
        if (!isPage(got)) {
          reasons.add(got.reason);
          transient ||= got.transient;
          continue;
        }
        const facts = readPageFacts(got.html);
        // 页面写明了原文语种，下一步就取那种语言的页面
        if (facts.language && !languages.includes(facts.language)) languages.splice(i + 1, 0, facts.language);
        const { outcome, text, problems, wrongPage } = readText(got.html, docIdOf(facts.application ?? publication), publication);
        if (outcome === 'not_fetched') for (const p of problems) reasons.add(p);
        const candidate: Best = {
          outcome, problems, transient, facts, page: got,
          // 只有一种原文语种的国家，不看页面怎么标
          language: pageLanguages(publication).length === 2 ? pageLanguages(publication)[0]! : (facts.language ?? languages[i]!),
          text,
        };
        const better = RANK[outcome] < RANK[best.outcome] || (outcome === best.outcome && ((text?.description.length ?? 0) > (best.text?.description.length ?? -1)));
        if (better && !(outcome === 'not_fetched' && wrongPage)) best = candidate;
        if (outcome === 'complete') return candidate;
      }
    }
  };

  const take = (m: Member) => {
    members.set(m.docId, m);
    for (const p of m.publications) covered.set(p, m.docId);
    if (members.size > MEMBER_LIMIT) throw new UserError(`家族超过 ${MEMBER_LIMIT} 件，可能把无关的专利也算进来了，已停止，没有写入`);
    options.onMember?.(m);
  };

  /** 已知与它们同一申请的其他文本：号码相同、别的页面写了申请号，或库里记在同一件上 */
  const alongside = (own: Iterable<string>, docId: string) => {
    const all = new Set(own);
    for (const p of [...all]) for (const s of options.stored?.get(p)?.publications ?? []) all.add(s);
    const keys = new Set([...all].map(numberKey));
    for (const p of [...queue, ...failed.keys()]) if (applications.get(p) === docId || keys.has(numberKey(p))) all.add(p);
    return all;
  };

  /** 页面的文本清单偶尔误列别的专利：不是同一局的，或已知属于另一件的，不能并进来 */
  const belongs = (p: string, publication: string, docId: string) => {
    if (p === publication) return true;
    if (officeOf(p) !== officeOf(publication)) return false;
    const member = members.get(covered.get(p) ?? '');
    const named = applications.get(p);
    const stored = options.stored?.get(p);
    return !(member && member.docId !== docId) && !(named && named !== docId)
      && !(stored && !stored.publications.includes(stored.docId) && stored.docId !== docId && !stored.publications.includes(publication));
  };

  /** 取一件；有授权文本的改取授权文本 */
  const visit = async (publication: string): Promise<Member | undefined> => {
    const first = await fetchText(publication);
    if (first.facts) learn(first.facts);
    const application = first.facts?.application;
    if (!application) {
      failed.set(publication, first);
      return undefined;
    }
    const docId = docIdOf(application);
    // 各文本的页面可能只列自己，先前取到的要合在一起选
    const prior = members.get(docId);
    const listed = (facts: PageFacts | undefined) => (facts?.publications ?? []).flatMap(({ publication: p }) => {
      if (!p || notMember(p)) return [];
      if (belongs(p, publication, docId)) return [p];
      misplaced.set(p, docId);
      return [];
    });
    let all = alongside([publication, ...listed(first.facts), ...(prior?.publications ?? [])], docId);
    let effective = publication;
    let best: Best = first;
    for (let next = chooseEffective(all); next !== effective; next = chooseEffective(all)) {
      effective = next;
      best = prior?.effective === next ? prior : failed.get(next) ?? (await fetchText(next));
      if (best.facts && best !== prior) learn(best.facts);
      all = alongside([...all, ...listed(best.facts)], docId);
    }
    const member: Member = {
      outcome: best.outcome, language: best.language, page: best.page, problems: best.problems, transient: best.transient,
      docId, effective, publications: [...all], url: best.page?.url,
      // 权利要求取自授权文本，申请信息以取到的那一页为准
      facts: best.facts ?? first.facts,
      text: best.text && { ...best.text, doc_id: docId },
    };
    for (const p of member.publications) failed.delete(p);
    take(member);
    return member;
  };

  let first = start;
  let seed: Member | undefined;
  const outside = notMember(start);
  // 不带种类代码的号码，按页面写明的公开号取
  if (outside || !kindOf(start)) {
    const page = await getPage(start, 'en', 0);
    const facts = page && isPage(page) ? readPageFacts(page.html) : undefined;
    if (!facts?.publication?.startsWith(start)) throw new UserError(`没有取到 ${start}，列不出家族：${page && !isPage(page) ? page.reason : '页面不是这一件'}`);
    if (outside) {
      learn(facts);
      excluded.set(start, outside.reason);
    } else first = facts.publication;
  }
  if (!outside) {
    seed = await visit(first);
    if (!seed && !options.retry) throw new UserError(`没有取到 ${first}，列不出家族：${failed.get(first)!.problems.join('；')}`);
  }

  // 授权文本先取，取到后同一申请的公开文本就不用再单独取
  const next = () => [...queue].filter((p) => !covered.has(p) && !failed.has(p)).sort((a, b) => Number(grantStateOf(b) === 'granted') - Number(grantStateOf(a) === 'granted') || a.localeCompare(b))[0];
  for (let p = next(); p !== undefined; p = next()) await visit(p);

  // 没有取到页面的，从其他成员的页面找申请号；还找不到就按号码归并，用公开号作临时编号
  const groups = new Map<string, string[]>();
  const sameApplication = (p: string, q: string) => numberKey(p) === numberKey(q) || Boolean(options.stored?.get(p)?.publications.includes(q));
  for (const p of failed.keys()) {
    const key = applications.get(p)
      ?? [...members.values()].find((m) => m.publications.some((q) => sameApplication(p, q)))?.docId
      ?? [...failed.keys()].filter((q) => sameApplication(p, q)).map((q) => applications.get(q)).find(Boolean)
      ?? `?${numberKey(options.stored?.get(p)?.publications[0] ?? p)}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  for (const [key, found] of groups) {
    const already = members.get(key);
    const publications = [...new Set([...(already?.publications ?? []), ...found])];
    const effective = chooseEffective(publications);
    if (already?.effective === effective) take({ ...already, publications });
    // 取到的只是公开文本、授权文本没取到时，也算没取到
    else take({ ...failed.get(effective)!, outcome: 'not_fetched', text: undefined, page: undefined, url: undefined, facts: already?.facts, docId: key.startsWith('?') ? effective : key, publications, effective });
  }

  const relations: Crawl['relations'] = new Map();
  for (const m of members.values()) {
    const found = new Map<string, NonNullable<ReturnType<Crawl['relations']['get']>>[number]>();
    // 同一母案会列两次，“Division-Into”是反过来的说法
    for (const r of [...(m.facts?.parents ?? [])].sort((a, b) => Number(/-into$/i.test(a.relation ?? '')) - Number(/-into$/i.test(b.relation ?? '')))) {
      const own = parentOf(r, covered);
      if (!own || own.parent === m.docId || found.has(own.parent)) continue;
      found.set(own.parent, { ...own, type: (r.relation ?? 'unknown').toLowerCase().replace(/[^a-z]+/g, '_') });
    }
    if (found.size) relations.set(m.docId, [...found.values()]);
  }
  return {
    seed: seed && members.get(seed.docId), members: [...members.values()], relations,
    excluded: [...excluded].map(([publication, reason]) => ({ publication, reason })),
    sharedPriority: [...shared].filter((p) => !covered.has(p)),
    // 后来查明确是同一件的不算
    misplaced: [...misplaced].filter(([p, docId]) => covered.get(p) !== docId).map(([p]) => p),
  };
}

function parentOf(row: PageRow, covered: ReadonlyMap<string, string>) {
  const member = row.publication && covered.get(row.publication);
  if (member) return { parent: member };
  if (!row.application) return undefined;
  const parent = docIdOf(row.application);
  if ([...covered.values()].includes(parent)) return { parent };
  const pct = /^(?:PCT|WO)/.test(parent) || (row.publication !== undefined && officeOf(row.publication) === 'WO');
  return { parent, outside_family: pct ? ('pct' as const) : /^US6[0-3]\d{6}/.test(parent) ? ('provisional' as const) : ('unpublished' as const) };
}
