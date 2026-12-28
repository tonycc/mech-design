// 只看号码本身就能确定的事：哪一局、什么权利、有没有授权、是不是译本

import { cleanPatentNumber, EPC_STATES, PatentOffice, type PATENT_RIGHT_TYPES, type GRANT_STATES } from '@mech-design/shared';

/** 整理输入的公开号：去掉空格、逗号、横线和斜线。不像公开号的返回 undefined */
export const cleanNumber = cleanPatentNumber;

export const officeOf = (publication: string): string => publication.slice(0, 2);
/** 文献种类代码，如 A1、B2；没写时为空 */
export const kindOf = (publication: string): string => /\d([A-Z]\d?)$/.exec(publication)?.[1] ?? '';

/** 申请号转为专利编号：去掉分隔符和末尾的种类字母。中国的校验位可以是 X，不当作种类字母。日本实用新型与发明的申请号会重复，保留 U */
export function docIdOf(application: string): string {
  const compact = application.toUpperCase().replace(/[^A-Z0-9.]/g, '');
  if ((compact.startsWith('JP') && compact.endsWith('U')) || /^CN\d{12}X$/.test(compact)) return compact;
  return compact.replace(/(?<=\d|X)[A-Z]$/, '');
}

export function rightTypeOf(publication: string): (typeof PATENT_RIGHT_TYPES)[number] {
  const kind = kindOf(publication);
  if (kind.startsWith('S') || publication.startsWith('USD')) return 'design';
  return /^[UYZ]/.test(kind) ? 'utility_model' : 'invention';
}

/** 授权前先公开、A 类一定不是授权文本的局 */
const PUBLISHES_FIRST = new Set(['CN', 'TW', 'JP', 'KR', 'US', 'DE', 'EP', 'WO']);

export function grantStateOf(publication: string): (typeof GRANT_STATES)[number] {
  const office = officeOf(publication);
  const kind = kindOf(publication);
  if (/^[BCESY]/.test(kind)) return 'granted';
  // 2001 年以前美国不公开申请，A 就是授权文本
  if (kind.startsWith('A')) return office === 'US' && /^US\d{1,7}A$/.test(publication) ? 'granted' : PUBLISHES_FIRST.has(office) ? 'published_only' : 'unknown';
  if (kind.startsWith('U')) {
    if (['CN', 'TW', 'DE'].includes(office)) return 'granted';
    if (office === 'JP') return /^JP\d{7}U/.test(publication) ? 'granted' : 'published_only';
    if (office === 'KR') return 'published_only';
  }
  return 'unknown';
}

/** 公开号里有没有授权文本；有的话就已经授权，即使还没有换用 */
export const hasGrant = (publications: string[]) => publications.some((p) => grantStateOf(p) === 'granted');

/** 澳大利亚临时申请：2002 年 7 月起年份后的第一位是 9，此前以 P 加一个字母开头 */
const isAustralianProvisional = (publication: string) => /^AU(?:\d{4}9\d{5}|P[A-Z]\d{6})A0$/.test(publication);

/** 不单独成件的文本及原因 */
export function notMember(publication: string): { kind: 'pct' | 'translation' | 'unpublished' | 'unknown_office'; reason: string } | undefined {
  const office = officeOf(publication);
  const kind = kindOf(publication);
  if (office === 'WO') return { kind: 'pct', reason: '国际申请本身不是专利权，须看它进入了哪些国家；没有列出的国家可能尚未公开' };
  if (!PatentOffice.safeParse(office).success) return { kind: 'unknown_office', reason: '不认识的国家或地区代码，没有收入' };
  // D0、A0 只表示登记过申请，核对依据见方案 3.4 节。英国的正式申请公开后另有 A 号，会单独列出；匈牙利的 D0 有正式申请，照常收入；没有核对过的国家不排除
  if (office === 'GB' && kind === 'D0') return { kind: 'unpublished', reason: '只登记了申请，没有公开文本' };
  if (isAustralianProvisional(publication)) return { kind: 'unpublished', reason: '澳大利亚临时申请，只用作优先权，不公开也不授权' };
  if (office === 'DE' && /^D\d$/.test(kind)) return { kind: 'translation', reason: '欧洲专利在德国的授权公告，归入该欧洲专利' };
  // 德国的 T5 是国际申请进入德国后的公开文本，不是译本
  const translation = /^T[1-4]?$/.test(kind) || (/^E\d?$/.test(kind) && ['AT', 'PT'].includes(office));
  if (translation && (EPC_STATES as readonly string[]).includes(office)) return { kind: 'translation', reason: '欧洲专利在该国的译本，归入该欧洲专利' };
  return undefined;
}

/** 只登记了申请的号码，本来就没有公开文本 */
export const isFilingOnly = (publication: string): boolean => /^[AD]0$/.test(kindOf(publication));
/** 检索报告、更正和只有申请号的，没有可用的全文 */
const hasNoText = (publication: string) => /^(?:A[3-9]|R\d?)$/.test(kindOf(publication)) || isFilingOnly(publication);
/** 美国 2001 年起授权文本才用 B1、B2，从 6167569 号开始；更早的号码带 B 的是再审证书 */
const isReexamination = (publication: string) => /^US\d+C\d$/.test(publication) || (/^US\d+B\d$/.test(publication) && Number(/\d+/.exec(publication)![0]) < 6_167_569);
/** 更正页、美国的再审证书和日本的登记号（C）：说明已经授权，但没有完整的权利要求。B9 是更正后的全文，德国 C2、俄罗斯 C1 是授权文本，都不在此列 */
export const isNotice = (publication: string): boolean => /^[A-Z]8$/.test(kindOf(publication)) || isReexamination(publication) || /^JP.*\dC\d?$/.test(publication);

/** 同类文本里种类代码靠后的较新；欧洲 B9 多是对 B1 的更正，异议后修改的 B2 比它新 */
const recency = (publication: string) => (officeOf(publication) === 'EP' && kindOf(publication) === 'B9' ? 'B1+' : kindOf(publication));

/** 从同一申请的各个文本里选出拆解所用的：有授权文本的一定用授权文本，同类取较新的。只看号码，抓取和核对已有记录时结果才一致 */
export function chooseEffective(publications: Iterable<string>): string {
  const order = (p: string) => (grantStateOf(p) === 'granted' ? (isNotice(p) ? 2 : 3) : hasNoText(p) ? 0 : 1);
  return [...publications].sort((a, b) => order(b) - order(a) || (recency(b) < recency(a) ? -1 : recency(b) > recency(a) ? 1 : 0) || b.localeCompare(a))[0]!;
}

/** 去掉种类代码后的号码。发明与实用新型会重号，所以另带权利类型 */
export const numberKey = (publication: string): string => `${publication.replace(/[A-Z]\d?$/, '')} ${rightTypeOf(publication)}`;

/** 各局的原文语种；欧洲专利可能是三种之一，先看英文页 */
const OFFICE_LANGUAGE: Record<string, readonly string[]> = {
  CN: ['zh'], TW: ['zh'], JP: ['ja'], KR: ['ko'], DE: ['de'], AT: ['de'], FR: ['fr'], EP: ['en', 'de', 'fr'], ES: ['es'], BR: ['pt'], RU: ['ru'],
};
/** 依次试哪些语言的页面。先取原文页；英文页有时在译文旁保留原文，放在最后备用 */
export const pageLanguages = (publication: string): string[] => [...new Set([...(OFFICE_LANGUAGE[officeOf(publication)] ?? []), 'en'])];
