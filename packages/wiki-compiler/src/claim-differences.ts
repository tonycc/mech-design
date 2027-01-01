// 规避参考的依据：去掉某个标准用语以后，各国各条独立权利要求在字面上缺不缺技术特征。全部由程序对照技术特征的记录得出，不经过模型

import { choicesIn, countryName, currentWording, narrowerTerms, type PatentRecord, recordHash, type SourceQuote, type StructureTerm } from '@mech-design/shared';
import { COMMON, type Family, type Library, type PatentFile } from './library.ts';
import { mergedId, mergedLibrary } from './merged-library.ts';

/** has 写了这个技术特征；absent 没有写；unknown 不能判断 */
export interface ClaimResult { claimNo: number; result: 'has' | 'absent' | 'unknown'; /** 为什么不能判断 */ reason?: string; quotes: { text: string; feature: string }[] }
export interface PatentResult { docId: string; country: string; publication: string; /** 整件都不能判断的原因 */ problem?: string; claims: ClaimResult[] }
export interface Comparison {
  term: StructureTerm;
  patents: PatentResult[];
  /** 逐国写明的结果 */
  text: string;
  sources: string[];
  quotes: SourceQuote[];
  /** 结果和所引原文的校验值；技术特征重新编号、译述改了说法都不影响它 */
  hash: string;
}

/** 暂用公开号作编号的，查到申请号后会换，不能引用 */
export const isTemporary = ({ doc_id, publications }: Pick<PatentRecord, 'doc_id' | 'publications'>) => publications.includes(doc_id);

const UNREAD: Partial<Record<PatentRecord['parse_state'], string>> = { not_fetched: '未取到原文', failed: '解析失败', not_split: '未拆解' };

/** 一个家族可以用到的标准用语 */
export function termsIn(library: Library, family: Family): StructureTerm[] {
  const scopes = new Set([COMMON, family.packageId, ...family.patents.flatMap((p) => Object.keys(p.record.domain_slots))]);
  return [...scopes].flatMap((s) => library.vocabularies.get(s)?.terms ?? []);
}

function compareClaim(claim: PatentRecord['independent_claims'][number], same: Set<string>, broader: StructureTerm[], known: Map<string, StructureTerm>): ClaimResult {
  const base = { claimNo: claim.claim_no, quotes: [] };
  const unknown = (reason: string): ClaimResult => ({ ...base, result: 'unknown', reason });
  const holding = claim.elements.filter((e) => e.structure_terms.some((t) => same.has(t)));
  // 复核对用语有疑问的，对应得不确定
  const choices = choicesIn(claim.elements);
  const plain = holding.filter((e) => !choices.has(e));
  const sure = plain.filter((e) => e.structure_terms.some((t) => same.has(t) && !known.get(t)?.candidate && !e.term_doubts?.some((d) => d.term === t)));
  if (sure.length) return { ...base, result: 'has', quotes: sure.map((e) => ({ text: e.source_clause_quote, feature: e.feature })) };
  if (plain.length < holding.length) return unknown('原文是择一写法');
  if (holding.length) return unknown('这个要件对应的用语还有疑问');
  const used = new Set(claim.elements.flatMap((e) => e.structure_terms));
  const wide = broader.filter((t) => used.has(t.id));
  if (wide.length) return unknown(`写的是范围更宽的“${wide.map((t) => t.name).join('、')}”`);
  // 候选用语可能是同一个意思的另一种叫法
  if (claim.elements.some((e) => e.term_doubts?.length || e.structure_terms.some((t) => !known.get(t) || known.get(t)!.candidate))) return unknown('用到的候选用语还没有确定含义');
  return { ...base, result: 'absent' };
}

/** 去掉一条用语，连同它所含的具体零件，逐国逐条对照。外观设计不参与。library 和 family 须是归并以后的 */
export function compareWithout(library: Library, family: Family, term: StructureTerm): Comparison {
  const terms = termsIn(library, family);
  const known = new Map(terms.map((t) => [t.id, t]));
  const same = new Set([term, ...narrowerTerms(term, terms)].map((t) => t.id));
  const broader = terms.filter((t) => !same.has(t.id) && narrowerTerms(t, terms).some((x) => x.id === term.id));
  const order = (p: PatentFile) => family.record.members.indexOf(p.record.doc_id);
  const patents = [...family.patents].filter((p) => p.record.patent_right_type !== 'design').sort((a, b) => order(a) - order(b)).map(({ record }): PatentResult => {
    const { doc_id: docId, country, effective_publication: publication, parse_state: state } = record;
    const own = { docId, country, publication };
    if (state !== 'elements_done' || !record.independent_claims.length) return { ...own, problem: UNREAD[state] ?? '未拆解', claims: [] };
    const open = (numbers: number[], reason: string) => numbers.map((claimNo): ClaimResult => ({ claimNo, result: 'unknown', reason, quotes: [] }));
    return {
      ...own,
      claims: [
        ...record.independent_claims.map((c) => compareClaim(c, same, broader, known)),
        ...open(record.cross_reference_claim_numbers, '引用其他主题，没有比对'), ...open(record.to_confirm_claim_numbers, '类型还没有确认'),
      ].sort((a, b) => a.claimNo - b.claimNo),
    };
  });
  const cited = patents.filter((p) => p.claims.length && !isTemporary(family.patents.find((x) => x.record.doc_id === p.docId)!.record));
  const sources = cited.flatMap((p) => p.claims.map((c) => `${p.docId}#${c.claimNo}`));
  const quotes = cited.flatMap((p) => p.claims.flatMap((c) => c.quotes.map((q) => ({ source: `${p.docId}#${c.claimNo}`, text: q.text }))));
  // 校验值按以前的叫法算：叫法变了不等于来源变了，否则以前提炼的都要重来
  const written = describe(term, patents);
  return { term, patents, text: currentWording(written), sources, quotes, hash: recordHash([written, sources, quotes]) };
}

/** 逐国写明；结果相同的国家写在一起，各国名称都列出。这里的“要件”不能改，校验值由它算出 */
function describe(term: StructureTerm, patents: PatentResult[]): string {
  const name = `“${term.name}”`;
  const several = (country: string) => patents.filter((p) => p.country === country).length > 1;
  const label = (p: PatentResult) => `${countryName(p.country)}${several(p.country) ? `（${p.publication}）` : ''}`;
  const all = (result: ClaimResult['result']) => patents.filter((p) => p.claims.length && p.claims.every((c) => c.result === result));
  const say = (group: PatentResult[], text: string) => (group.length ? [`${group.map(label).join('、')}${text}`] : []);
  const mixed = patents.filter((p) => p.claims.length && new Set(p.claims.map((c) => c.result)).size > 1).map((p) => {
    const nos = (result: ClaimResult['result']) => p.claims.filter((c) => c.result === result).map((c) => c.claimNo).join('、');
    return `${label(p)}${[
      nos('has') && `权利要求 ${nos('has')} 要求${name}，去掉后字面上缺少该要件`, nos('absent') && `权利要求 ${nos('absent')} 没有要求${name}，去掉后不因此缺少要件`,
      ...unclear(p),
    ].filter(Boolean).join('，')}`;
  });
  const problems = [...new Set(patents.flatMap((p) => p.problem ?? []))];
  return [
    ...say(all('has'), `的独立权利要求都要求${name}，去掉后字面上缺少该要件`),
    ...mixed,
    ...say(all('absent'), `的独立权利要求都没有要求${name}，去掉后不因此缺少要件`),
    ...all('unknown').map((p) => `${label(p)}${unclear(p).join('，')}`),
    ...problems.flatMap((problem) => say(patents.filter((p) => p.problem === problem), `${problem}，不能判断`)),
  ].join('；');
}
const unclear = (p: PatentResult) => {
  const open = p.claims.filter((c) => c.result === 'unknown');
  return [...new Set(open.map((c) => c.reason!))].map((reason) => `权利要求 ${open.filter((c) => c.reason === reason).map((c) => c.claimNo).join('、')} ${reason}，不能判断`);
};

/** 可以写成规避参考的：确认过的用语，而且至少有一条独立权利要求确实要求它 */
export function differencesOf(given: Library, { record }: Pick<Family, 'record'>): Comparison[] {
  const library = mergedLibrary(given);
  const family = library.families.find((f) => f.record.family_id === record.family_id);
  if (!family) return [];
  let known = found.get(family);
  if (!known) {
    const terms = new Map(termsIn(library, family).filter((t) => !t.candidate).map((t) => [t.id, t]));
    found.set(family, known = [...terms.values()].map((t) => compareWithout(library, family, t)).filter((c) => c.patents.some((p) => p.claims.some((x) => x.result === 'has'))));
  }
  return known;
}
/** 读一次记录只比一次；重新读取的是新的对象 */
const found = new WeakMap<Family, Comparison[]>();

/** 按记录里写的用语重新比对；家族或用语已经不在、或没有一条权利要求要求它的，返回 undefined */
export function compareAgain(library: Library, { family_id, term }: { family_id: string; term: string }): Comparison | undefined {
  const family = library.families.find((f) => f.record.family_id === family_id);
  return family && differencesOf(library, family).find((c) => c.term.id === mergedId(library, term));
}
