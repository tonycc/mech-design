// 从已保存的 Google Patents 单篇专利页取出原文，生成 .text.json 的内容

import type { PatentText } from '@mech-design/shared';
import { type ChildNode, type Element, isTag, isText } from 'domhandler';
import { findAll, findOne } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { type NumberedClaim, parseClaimTree } from './claim-tree-parser.ts';
import { looksEnglish, officeLanguageProblem } from './original-text.ts';

const clean = (parts: readonly string[]) => parts.join(' ').replace(/[\s\u0085]+/gu, ' ').trim();
/** 专利页在权利要求前面放的标题，如“What is claimed is:” */
const isHeading = (text: string) => text.length <= 80 && /claim|anspr|revendication|請求|请求|权利要求|權利要求|청구/iu.test(text);
const hasClass = (e: Element, name: string) => (e.attribs['class'] ?? '').split(/\s+/).includes(name);

/** 按顺序列出文字，并标明它是不是译文页里保留的原文、是不是有原文对照的译文 */
function* pieces(nodes: readonly ChildNode[], original = false, translated = false): Generator<{ text: string; original: boolean; translated: boolean } | Element> {
  for (const node of nodes) {
    if (isText(node)) yield { text: node.data, original, translated: translated && !original };
    else if (isTag(node)) {
      yield node;
      const paired = hasClass(node, 'notranslate') && findOne((e) => hasClass(e, 'google-src-text'), node.children) !== null;
      yield* pieces(node.children, original || hasClass(node, 'google-src-text'), translated || paired);
    }
  }
}

class Passage {
  readonly all: string[] = [];
  readonly original: string[] = [];
  /** 既不是保留的原文、也不是有原文对照的译文，只取原文时会丢掉 */
  readonly loose: string[] = [];
  hasPicture = false;
  add(p: { text: string; original: boolean; translated: boolean }) {
    this.all.push(p.text);
    if (p.original) this.original.push(p.text);
    else if (!p.translated) this.loose.push(p.text);
  }
  /** 只有一部分带原文，取出来会缺字 */
  get incomplete() {
    return this.original.length > 0 && /[\p{L}\p{N}]/u.test(this.loose.join(''));
  }
  /** 有保留的原文就只取原文，不取译文 */
  get text() {
    return clean(this.original.length ? this.original : this.all);
  }
}

/** 去掉写在正文前的本条编号：“1.”或“【請求項１】”；“1.5 mm”是正文 */
const withoutLabel = (text: string, claimNo: number) =>
  text.replace(/^(?:(\p{Nd}+)\s*[.．、](?!\p{Nd})|【請求項\s*(\p{Nd}+)】)\s*/u, (label, a, b) => (Number((a ?? b).normalize('NFKC')) === claimNo ? '' : label));

const section = (nodes: ChildNode[], name: string) => findOne((e) => e.name === 'section' && e.attribs['itemprop'] === name, nodes);
const itemText = (nodes: ChildNode[], name: string) => {
  const e = findOne((x) => x.attribs['itemprop'] === name, nodes);
  return e ? clean([...pieces(e.children)].flatMap((p) => ('text' in p ? [p.text] : []))) : undefined;
};

/** page：不是这一件的页面；original：没有该国原文；claims：权利要求取不准；description：说明书没有取全 */
export interface PageIssue { part: 'page' | 'original' | 'claims' | 'description'; message: string }

/**
 * 读一页专利。problems 不为空时，text 不完整或不可信，不能直接入库；issues 是同样的问题，另标明出在哪一部分。
 * 只有说明书的问题时，权利要求仍然可用。publication 是预期的公开号，与页面不符说明拿错了文件
 */
export function readPatentPage(html: string, docId: string, publication: string): { text: PatentText; problems: string[]; issues: PageIssue[] } {
  const issues: PageIssue[] = [];
  const report = (part: PageIssue['part'], ...messages: string[]) => issues.push(...messages.map((message) => ({ part, message })));
  const nodes = parseDocument(html).children as ChildNode[];
  const found = itemText(nodes, 'publicationNumber');
  if (found !== publication) report('page', `原件是 ${found ?? '无法识别的页面'}，不是 ${publication}`);

  const claimsNode = section(nodes, 'claims');
  const contentNode = claimsNode && findOne((e) => e.attribs['itemprop'] === 'content', claimsNode.children);
  const lead: string[] = [];
  const passages: { claim_no: number; passage: Passage }[] = [];
  for (const p of pieces(contentNode?.children ?? [])) {
    const passage = passages.at(-1)?.passage;
    if ('text' in p) passage ? passage.add(p) : lead.push(p.text);
    else if ((p.name === 'div' || p.name === 'claim') && /^\d+$/.test(p.attribs['num'] ?? '')) {
      passages.push({ claim_no: Number(p.attribs['num']), passage: new Passage() });
    } else if (passage && (/^(?:img|svg|object|maths?)$/.test(p.name) || hasClass(p, 'patent-image-not-available'))) passage.hasPicture = true;
  }
  if (!passages.length) report('original', '原件里没有权利要求');
  if (/[\p{L}\p{N}]/u.test(clean(lead)) && !isHeading(clean(lead))) report('claims', `第一条权利要求之前还有文字：${clean(lead).slice(0, 40)}`);
  const translated = passages.some((c) => c.passage.original.length);
  const claims = passages.map(({ claim_no, passage }): NumberedClaim => {
    if (translated && !passage.original.length) report('original', `权利要求 ${claim_no} 只有译文，没有原文`);
    else if (passage.incomplete) report('original', `权利要求 ${claim_no} 有一部分没有原文`);
    if (passage.hasPicture) report('claims', `权利要求 ${claim_no} 有内容是图片，未取出`);
    return { claim_no, text: withoutLabel(passage.text, claim_no) };
  });

  const tree = parseClaimTree(claims);
  report('claims', ...tree.problems);
  const declared = claimsNode && itemText(claimsNode.children, 'count');
  if (claimsNode && !/^\d+$/.test(declared ?? '')) report('claims', '原件没有写明权利要求条数，无法核对');
  else if (claimsNode && Number(declared) !== claims.length) report('claims', `原件写明 ${declared} 条权利要求，实际取到 ${claims.length} 条`);

  const description = new Passage();
  const body = new Passage();
  const descriptionNode = section(nodes, 'description');
  for (const p of pieces(descriptionNode?.children ?? [])) if ('text' in p) description.add(p);
  const bodyNode = descriptionNode && findOne((e) => e.attribs['itemprop'] === 'content', descriptionNode.children);
  for (const p of pieces(bodyNode?.children ?? [])) if ('text' in p) body.add(p);
  if (!body.text) report('description', '原件里没有说明书');
  else if (body.incomplete) report('description', '说明书有一部分没有原文');

  const text = { doc_id: docId, publication, claims: tree.claims, description: description.text };
  const office = publication.slice(0, 2);
  const live = tree.claims.filter((c) => c.kind !== 'deleted');
  const content = live.map((c) => c.text).join('\n');
  const parts: [string, string][] = [['权利要求', content], ['说明书', body.text]];
  const wrong = parts.flatMap(([part, value]): PageIssue[] => {
    const problem = officeLanguageProblem(value, office);
    return problem ? [{ part: part === '说明书' ? 'description' : 'original', message: `${part}${problem}` }] : [];
  });
  // 整体没问题时再逐条看，找出混在原文里的译文
  if (!officeLanguageProblem(content, office)) {
    for (const c of live) {
      const problem = officeLanguageProblem(c.text, office) ?? (!looksEnglish(content) && looksEnglish(c.text) ? '像是英文译本' : undefined);
      if (problem) wrong.push({ part: 'original', message: `权利要求 ${c.claim_no} ${problem}` });
    }
  }
  for (const w of wrong) report(w.part, `${w.message}，须用该国原文，不得用机器翻译`);
  // 没列出语种的国家，靠页面自己标明的译文来判断
  for (const [part, node, passages] of [['original', claimsNode, translated], ['description', descriptionNode, body.original.length > 0]] as const) {
    if (node && !passages && !issues.some((i) => i.part === part) && itemText(node.children, 'translatedLanguage')) report(part, '页面只有机器翻译，没有原文');
  }
  return { text, problems: issues.map((i) => i.message), issues };
}

/** 页面表格里的一行，写着另一件申请或文本 */
export interface PageRow { application?: string | undefined; publication?: string | undefined; relation?: string | undefined; date?: string | undefined }
/** 专利页上除原文以外的信息 */
export interface PageFacts {
  publication: string | undefined;
  application: string | undefined;
  title: string | undefined;
  assignee: string | undefined;
  /** 公开源给出的状态，不是官方结论 */
  status: string | undefined;
  expiration: string | undefined;
  /** 原文的语种代码；页面没有标明时为空 */
  language: string | undefined;
  /** 同一申请的各个文本 */
  publications: PageRow[];
  /** 同族清单，不含本件 */
  family: PageRow[];
  parents: PageRow[];
  children: PageRow[];
  /** 本件要求的优先权，以及要求本件优先权的申请 */
  priorities: PageRow[];
  /** 页面别处给出的“申请号与代表文本”对应关系 */
  others: PageRow[];
}

const LANGUAGE_CODES: Record<string, string> = {
  Chinese: 'zh', Japanese: 'ja', Korean: 'ko', German: 'de', French: 'fr', English: 'en', Spanish: 'es', Portuguese: 'pt', Russian: 'ru', Italian: 'it',
  Dutch: 'nl', Danish: 'da', Swedish: 'sv', Finnish: 'fi', Norwegian: 'no', Polish: 'pl', Czech: 'cs', Turkish: 'tr', Ukrainian: 'uk',
};

/** 页面上“下载 PDF”的地址；没有的为 undefined。不放进 PageFacts：那会改变已存网页的校验值，使没有变的页面再存一份 */
export const pdfLinkOf = (html: string): string | undefined =>
  findOne((e) => e.name === 'a' && e.attribs['itemprop'] === 'pdfLink', parseDocument(html).children as ChildNode[])?.attribs['href']?.trim() || undefined;

export function readPageFacts(html: string): PageFacts {
  const nodes = parseDocument(html).children as ChildNode[];
  const prop = (e: Element) => e.attribs['itemprop'];
  const rows = (...names: string[]): PageRow[] =>
    findAll((e) => e.name === 'tr' && names.includes(prop(e) ?? ''), nodes).map((e) => {
      const get = (name: string) => itemText(e.children, name) || undefined;
      return {
        application: get('applicationNumber'),
        publication: get('publicationNumber') ?? get('representativePublication'),
        relation: get('relationType'),
        date: get('publicationDate') ?? (get('priorityDate') || get('filingDate')),
      };
    });
  const status = findOne((e) => prop(e) === 'legalStatusIfi', nodes);
  const claims = section(nodes, 'claims');
  const translatedFrom = claims && itemText(claims.children, 'translatedLanguage');
  const marked = claims && findOne((e) => Boolean(e.attribs['lang'] && e.attribs['load-source']), claims.children);
  return {
    publication: itemText(nodes, 'publicationNumber'),
    application: itemText(nodes, 'applicationNumber'),
    title: itemText(nodes, 'title'),
    assignee: itemText(nodes, 'assigneeOriginal') || itemText(nodes, 'assigneeCurrent') || undefined,
    status: status ? itemText(status.children, 'status') : undefined,
    expiration: status ? itemText(status.children, 'expiration') : undefined,
    language: translatedFrom ? LANGUAGE_CODES[translatedFrom] : marked?.attribs['lang']?.toLowerCase(),
    publications: rows('pubs'),
    family: rows('docdbFamily'),
    parents: rows('parentApps'),
    children: rows('childApps'),
    priorities: rows('priorityApps', 'appsClaimingPriority'),
    others: rows('applications'),
  };
}

type Claim = PatentText['claims'][number];

/** 重新解析的结果与已有文件有哪些不同 */
export function differences(before: PatentText, after: PatentText): string[] {
  const out: string[] = [];
  if (before.doc_id !== after.doc_id || before.publication !== after.publication) out.push('不是同一件或同一文本');
  if (before.claims.length !== after.claims.length) out.push(`权利要求 ${before.claims.length} 条，原件 ${after.claims.length} 条`);
  const show = (c: Claim) => `${c.kind} [${c.refers_to.join(', ')}]`;
  const [old, now] = [before, after].map((t) => new Map(t.claims.map((c) => [c.claim_no, c]))) as [Map<number, Claim>, Map<number, Claim>];
  for (const n of [...new Set([...old.keys(), ...now.keys()])].sort((a, b) => a - b)) {
    const [b, c] = [old.get(n), now.get(n)];
    if (!b || !c) {
      out.push(b ? `原件没有权利要求 ${n}` : `已有文件没有权利要求 ${n}`);
      continue;
    }
    if (b.text !== c.text || b.hash !== c.hash) out.push(`权利要求 ${n} 的原文不同`);
    if (show(b) !== show(c)) out.push(`权利要求 ${n} 记为 ${show(b)}，按原件应为 ${show(c)}`);
  }
  if (before.description !== after.description) out.push('说明书不同');
  return out;
}
