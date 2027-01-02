// 受控 Wiki 编译器：由记录直接渲染各国法律状态、结构方案（形态学选型表）和来源阅读页，随记录在同一事务里更新。
// 页面供人和智能体阅读，专利比对和放行只读记录，不读这里。
// 内容只由记录决定：不写生成时间，不看当天日期，不用随 Node 版本变化的地区名称和排序

import {
  cautionOf, CHOICE_NOTE, CLAIM_KIND, compareStructure, currentWording, explainLight, isChoice, KNOWLEDGE_KIND, type KnowledgeRecord, LIGHT_NAME, LIGHT_ORDER, OTHER_STATES, recordHash, relatedTerms, RIGHT_TYPE, termLabel, textHash, VERDICT_NAME, VERDICTS,
  withConfirmedKinds,
} from '@mech-design/shared';
import { expandRights } from './check.ts';
import { citedBy, knowledgeHash, patentHash, validReview } from './content-hash.ts';
import type { Family, Library, PatentFile } from './library.ts';
import { mergedLibrary } from './merged-library.ts';
import { sourceState } from './source-basis.ts';
import { expectedPages, type PageRef, slugOf } from './wiki-pages.ts';

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortBy = <T>(list: Iterable<T>, ...keys: ((x: T) => string)[]) => [...list].sort((a, b) => keys.reduce((n, key) => n || byCode(key(a), key(b)), 0));

/** 键的先后、没有填写和空的清单不算内容；记录格式以后加了可以不填的字段，原有的校验值也不变 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? value.map(canonical) : undefined;
  if (typeof value !== 'object' || value === null) return value ?? undefined;
  return Object.fromEntries(sortBy(Object.entries(value), ([k]) => k).map(([k, v]) => [k, canonical(v)]).filter(([, v]) => v !== undefined));
}
const hashOf = (content: object) => recordHash([canonical(content)]);

/** 记录里的文字放进一行，不与表格和标签混淆 */
const inline = (text: string | number) => String(text).replace(/\s*\n\s*/g, ' ').replace(/</g, '&lt;').replace(/\|/g, '\\|');
/** 原文逐字照录 */
const quote = (text: string, indent = '') => text.split('\n').map((line) => `${indent}> ${line}`).join('\n');
const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `|${' --- |'.repeat(head.length)}`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
/** 国家在后面各列，第一行写明库里有几件；各行都相同的国家合成一列 */
function byCountry(head: string[], { all: countries, count }: Columns, rows: { cells: string[]; at: (country: string) => string }[]): string {
  const groups = new Map<string, { names: string[]; cells: string[] }>();
  for (const c of countries) {
    const cells = [`${count(c)} 件`, ...rows.map((r) => r.at(c))];
    const key = JSON.stringify(cells);
    groups.set(key, { cells, names: [...(groups.get(key)?.names ?? []), columnName(c)] });
  }
  const columns = [...groups.values()];
  return table([...head, ...columns.map((c) => c.names.join('、'))], [{ cells: ['库里的专利', ...head.slice(1).map(() => '')] }, ...rows].map((r, i) => [...r.cells, ...columns.map((c) => c.cells[i]!)]));
}
const bullet = (...items: (string | false | undefined)[]) => items.filter(Boolean).map((x) => `- ${x as string}`).join('\n');
const FOOT = '查出 0 件只表示库里没有，不代表没有风险。灯号按知识库的记录得出，不含本公司自行查册，只比字面，缺少技术特征的仍要看等同侵权。未经专利代理人审核，外观设计未筛查。';

/** 一件专利里页面用得到的内容；校验值只算这些，改了注释、原件路径等不算变化 */
function patentView(patent: PatentFile) {
  const { record: r } = patent;
  const text = withConfirmedKinds(r, patent.text);
  const confirmed = new Set(r.confirmed_claim_kinds?.map((c) => c.claim_no));
  const split = new Map(r.independent_claims.map((c) => [c.claim_no, c]));
  const rights = sortBy(expandRights(r), (x) => x.country).map((x) => ({
    country: x.country, ...explainLight({ parseState: r.parse_state }, { publicSourceStatus: x.public_source_status, officialRegisterVerified: x.official_register_verified, statusLight: x.status_light }),
    expiry: x.est_expiry ?? undefined, note: x.note, checkedBy: x.checked_by, checkedOn: x.checked_on, registerName: x.register_name, queryRef: x.query_ref, source: x.public_source_status, verified: x.official_register_verified,
  }));
  const claims = [...text.claims].sort((a, b) => a.claim_no - b.claim_no).map((c) => {
    const own = split.get(c.claim_no);
    return {
      no: c.claim_no, kind: c.kind, confirmed: confirmed.has(c.claim_no), refersTo: c.refers_to, text: c.text, note: own?.scope_difference_note,
      elements: own?.elements.map((e) => ({ id: e.id, quote: e.source_clause_quote, feature: e.feature, species: e.covered_mechanical_species ?? [], terms: e.structure_terms })),
    };
  });
  const content = {
    family: r.family_id, country: r.country, type: r.patent_right_type, publications: r.publications, publication: r.effective_publication, language: r.text_language,
    parseState: r.parse_state, problem: r.split_problem, sameModel: r.same_model_review, review: validReview(r, patentHash(patent)), url: r.source_url, scopeVsUs: r.scope_vs_us,
    description: patent.text.description && textHash(patent.text.description), incomplete: patent.text.description_incomplete, rights, claims,
  };
  return { id: r.doc_id, ...content, hash: hashOf(content), explicit: new Set(r.rights.flatMap((x) => x.countries).filter((c) => c !== OTHER_STATES)), elements: r.independent_claims };
}
type PatentView = ReturnType<typeof patentView>;
type Knowledge = { id: string; hash: string; record: KnowledgeRecord; review: ReturnType<typeof validReview>; /** 所引的原文或各国比对结果变了，等着重新提炼 */ changed?: true; references: ReturnType<typeof citedBy> };

/** 全部记录整理成页面用的样子，各页共用 */
function viewOf(library: Library, records: Library) {
  const families = library.families.map((family) => ({ family, patents: sortBy(family.patents.map(patentView), (p) => p.country, (p) => p.id) }));
  // 归并不算改过内容，按原来的记录算
  const hashes = new Map(records.knowledge.map(({ record }) => [record.record_id, knowledgeHash(records, record)]));
  const knowledge = sortBy(library.knowledge.map(({ record }): Knowledge => {
    // source_basis 只用来看来源变没变，不算内容
    const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, source_basis: _basis, ...content } = record;
    const changed = sourceState(library, record)?.changed ? { changed: true as const } : {};
    const review = validReview(record, hashes.get(record.record_id)!);
    return { id: record.record_id, hash: hashOf({ content, review, ...changed }), record, review, ...changed, references: citedBy(library, record) };
  }), (k) => k.id);
  return {
    library, families, knowledge,
    publications: new Map(families.flatMap((f) => f.patents).map((p) => [p.id, p.publication])),
    terms: new Map(library.vocabulary.structure_terms.map((t) => [t.id, t])),
    slugs: new Set(expectedPages(library).map(slugOf)),
  };
}
type View = ReturnType<typeof viewOf>;
type FamilyView = View['families'][number];

/** 正在写的一页。凡是写进页面的记录都经过这里取，编号和校验值随之记下 */
class Page {
  readonly cited = new Map<string, string>();
  readonly parts: string[] = [];
  readonly view: View;
  readonly ref: PageRef;
  constructor(view: View, ref: PageRef) {
    this.view = view;
    this.ref = ref;
  }
  add(...parts: (string | false | undefined)[]) {
    this.parts.push(...parts.filter((p): p is string => Boolean(p)));
  }
  cite(id: string, content: object): string {
    if (!this.cited.has(id)) this.cited.set(id, hashOf(content));
    return `[${id}]`;
  }
  patent(p: PatentView): string {
    this.cited.set(p.id, p.hash);
    return `[${p.id}]`;
  }
  family({ family }: FamilyView): string {
    const { family_id, title, assignee_or_author } = family.record;
    return this.cite(family_id, { title, assignee_or_author });
  }
  /** 同义词只用来查找，不写在页面里；它若改变了对照结果，页面内容自然不同 */
  term(id: string): string {
    const term = this.view.terms.get(id);
    if (!term) return id;
    this.cite(`term/${id}`, { name: term.name, short: term.short_name, confirmed: !term.candidate, includes: term.includes });
    return inline(termLabel(term));
  }
  /** 链接写目标页面的编号，如 source/家族编号 */
  link(text: string, slug: string): string {
    return this.view.slugs.has(slug) ? `[${text}](<${slug}>)` : text;
  }
  row(): WikiPage {
    return { slug: slugOf(this.ref), title: this.ref.title, body: `${this.parts.join('\n\n')}\n`, citations: sortBy(this.cited, ([k]) => k).map(([record, hash]) => ({ record, hash })) };
  }
}

const lightText = ({ light, reason }: { light: keyof typeof LIGHT_NAME; reason: string }) => `${LIGHT_NAME[light]} ${reason}`;
interface Columns { named: string[]; all: string[]; count: (country: string) => number }
/** 页面上逐列写出的国家：专利记录里点名的。其余欧洲生效国合成一列 */
function columnsOf(patents: PatentView[]): Columns {
  const named = sortBy(new Set(patents.flatMap((p) => [...p.explicit])), (c) => c);
  const others = patents.some((p) => p.rights.some((r) => !named.includes(r.country)));
  return { named, all: [...named, ...(others ? [OTHER_STATES] : [])], count: (country) => patents.filter((p) => inColumn(p, country, named)).length };
}
const columnName = (c: string) => (c === OTHER_STATES ? '其他欧洲生效国' : c);
const inColumn = (p: PatentView, column: string, named: string[]) => p.rights.find((r) => (column === OTHER_STATES ? !named.includes(r.country) : r.country === column));

/** 一条设计知识，连同适用条件、可信程度和来源 */
function knowledgeItem(page: Page, k: Knowledge): string {
  const { record: r } = k;
  page.cited.set(k.id, k.hash);
  const sources = r.sources.map((source) => {
    const [id = '', anchor = ''] = source.split('#');
    const reference = k.references.find((x) => x.ref_id === id);
    if (!reference) return `${inline(page.view.publications.get(id) ?? id)} [${source}]`;
    page.cite(id, reference);
    return `${inline(reference.title)}（${inline(reference.author_or_publisher)}，${inline(reference.edition)}）[${id}#${inline(anchor)}]`;
  });
  return [
    `- **${KNOWLEDGE_KIND[r.kind] ?? r.kind}** ${inline(r.statement)} [${k.id}]`,
    ...bullet(
      k.changed && '来源已变',
      r.metric !== undefined && r.value !== undefined && `${inline(r.metric)}：${r.value}${r.unit === '1' ? '' : ` ${r.unit}`}`,
      r.literal_check && `字面：${inline(currentWording(r.literal_check))}`,
      r.kind === 'failure_mode' && `严重度：${r.severity ? inline(r.severity) : '未填写'}`,
      r.required_measure && `对应措施：${inline(r.required_measure)}`,
      `适用条件：${inline(r.conditions)}`,
      `可信程度：${inline(r.credibility)}`,
      cautionOf(r.kind) ?? undefined,
      `来源：${sources.join('；')}`,
    ).split('\n').map((l) => `  ${l}`),
    ...quotesOf(r),
  ].join('\n');
}
/** 逐字引文，按出处列出；同一句既支持结论又支持措施的只写一次 */
function quotesOf({ source_quotes: quotes = [] }: KnowledgeRecord): string[] {
  return [...new Set(quotes.map((q) => q.source))].map((source) => [
    `  - 引文 [${source}]：`, ...[...new Set(quotes.filter((q) => q.source === source).map((q) => q.text))].flatMap((text) => ['', quote(text, '    ')]), '',
  ].join('\n'));
}

const compared = (families: FamilyView[]) => families.flatMap((f) => f.patents.filter((p) => p.type !== 'design').map((patent) => ({ family: f, patent })));
const designs = (families: FamilyView[]) => families.flatMap((f) => f.patents).filter((p) => p.type === 'design');

/** 每件专利一行，各国一列 */
function lights(page: Page, families: FamilyView[], columns: Columns) {
  const rows = compared(families);
  if (rows.length) {
    page.add(byCountry(['专利', '家族'], columns, rows.map(({ family, patent }) => ({ cells: [
      `${inline(patent.publication)} ${page.patent(patent)}`,
      `${page.link(inline(family.family.record.title), `source/${family.family.record.family_id}`)} ${page.family(family)}`,
    ], at: (c) => { const right = inColumn(patent, c, columns.named); return right ? lightText(right) : ''; } }))));
  } else page.add('库里没有查到专利，不代表没有风险。');
  const own = designs(families);
  if (own.length) page.add(`外观设计 ${own.length} 件，未筛查：${own.map((p) => `${inline(p.publication)} ${page.patent(p)}`).join('、')}`);
}

function statusPage(page: Page) {
  const { families } = page.view;
  page.add('# 各国法律状态', FOOT);
  lights(page, families, columnsOf(compared(families).map((x) => x.patent)));
}

/** 一种结构方案：各国结果、逐件依据、失效模式和相关专利。与它没有共同用语的家族不逐件列，只写件数，不能当作没有风险 */
function structurePage(page: Page) {
  const k = page.view.knowledge.find((x) => x.id === page.ref.id)!;
  const { record: r } = k;
  page.cited.set(k.id, k.hash);
  const terms = page.view.library.vocabulary.structure_terms;
  const own = relatedTerms(r.structure_terms!, terms);
  const shares = (f: FamilyView) => f.patents.some((p) => p.elements.some((c) => c.elements.some((e) => e.structure_terms.some((t) => own.has(t)))));
  const all = compared(page.view.families);
  // 没有拆解的没有比对过，照样逐件列出
  const near = all.filter(({ family, patent }) => patent.parseState !== 'elements_done' || shares(family));
  const far = all.filter((x) => !near.includes(x));
  const columns = columnsOf(all.map((x) => x.patent));
  const rows = near.map(({ patent: p }) => ({
    p,
    // 全部确认失效的不比对
    result: p.rights.every((x) => x.light === 'WHITE') ? null : compareStructure(
      { structureTerms: r.structure_terms!, equivalenceRisk: r.equivalence_risk ?? null },
      { parseState: p.parseState, claims: p.claims.map((c) => ({ claimNo: c.no, kind: c.kind, elements: p.elements.find((x) => x.claim_no === c.no)?.elements ?? null })) }, terms),
  }));
  const having = (presence: string) => sortBy(Object.entries(r.structure_terms!).filter(([, p]) => p === presence), ([id]) => id).map(([id]) => page.term(id)).join('、');
  page.add(`# ${inline(r.statement)} [${k.id}]`, FOOT, bullet(
    k.changed && '来源已变',
    having('yes') && `有：${having('yes')}`,
    having('no') && `没有：${having('no')}`,
    having('unclear') && `是否算有，须由代理人判断：${having('unclear')}`,
    r.equivalence_risk && `等同侵权风险：${inline(r.equivalence_risk)}`,
    `适用条件：${inline(r.conditions)}`,
    `可信程度：${inline(r.credibility)}`,
    `来源：${r.sources.map((s) => `[${s}]`).join('、')}`,
  ));

  page.add('## 各国结果');
  if (all.length) {
    const count = (name: string, n: number) => (n ? [`${name} ${n} 件`] : []);
    page.add(byCountry(['结构'], columns, [{ cells: [inline(r.statement)], at: (c) => {
      const found = rows.flatMap(({ p, result }) => { const right = inColumn(p, c, columns.named); return right ? [right.light === 'WHITE' ? 'white' : result!.verdict] : []; });
      return [
        ...VERDICTS.flatMap((v) => count(VERDICT_NAME[v], found.filter((x) => x === v).length)), ...count('已查册失效', found.filter((x) => x === 'white').length),
        ...count('没有共同用语', far.filter(({ patent }) => inColumn(patent, c, columns.named)).length),
      ].join('；');
    } }]));
  } else page.add('库里没有查到专利，不代表没有风险。');
  if (rows.length) {
    page.add(table(['专利', '结果', '依据'], rows.map(({ p, result }) => [
      `${inline(p.publication)} ${page.patent(p)}`,
      result ? VERDICT_NAME[result.verdict] : '已查册失效，没有比对',
      result ? [
        ...result.claims.map((c) => `${c.terms.map((t) => page.term(t)).join('、')} [${p.id}#${c.claimNo}]`.trim()),
        ...(result.verdict === 'see_text' ? [p.parseState === 'elements_done' ? '没有可以比对的技术特征' : PARSE_STATE[p.parseState]] : []),
        ...(isChoice(result) ? [CHOICE_NOTE] : []),
        ...(result.equivalenceRisk ? ['等同侵权风险'] : []),
        ...(result.notCompared.length ? [`权利要求 ${result.notCompared.join('、')} 没有参与比对`] : []),
      ].join('；') : '',
    ])));
  }

  const related = sortBy(r.related_records, (x) => x).flatMap((id) => page.view.knowledge.find((x) => x.id === id) ?? []);
  const failures = related.filter((x) => x.record.kind === 'failure_mode');
  const others = related.filter((x) => x.record.kind !== 'failure_mode');
  page.add('## 失效模式', failures.length ? failures.map((x) => knowledgeItem(page, x)).join('\n') : '未录入。');
  if (others.length) page.add('## 相关设计知识', others.map((x) => knowledgeItem(page, x)).join('\n'));
  page.add('## 相关专利');
  const families = page.view.families.filter((f) => near.some((x) => x.family === f));
  if (families.length || !all.length) lights(page, families, columnsOf(compared(families).map((x) => x.patent)));
  if (far.length) page.add(`另有 ${new Set(far.map((x) => x.family)).size} 个家族、${far.length} 件专利与这种结构没有共同用语，没有逐件列出，${page.link('各国法律状态', 'status')}里有全部专利。没有共同用语不代表没有风险。`);
}

const PARSE_STATE = { elements_done: '已拆解', not_split: '未拆解，没有参与比对', not_fetched: '未取到原文，不能判断是否落入', failed: '权利要求没有解析出来，不能判断是否落入' };

function sourcePage(page: Page) {
  const own = page.view.families.find((f) => f.family.record.family_id === page.ref.id)!;
  const { family, patents } = own;
  page.add(`# ${inline(family.record.title)} ${page.family(own)}`, FOOT);
  page.add(bullet(`权利人：${inline(family.record.assignee_or_author)}`, `同族 ${patents.length} 件：${patents.map((p) => inline(p.publication)).join('、')}`));

  for (const p of patents) {
    const groups = new Map<string, { right: PatentView['rights'][number]; countries: string[] }>();
    for (const right of p.rights) {
      const { country, source: _source, verified: _verified, ...shown } = right;
      const key = JSON.stringify(shown);
      groups.set(key, { right, countries: [...(groups.get(key)?.countries ?? []), country] });
    }
    const split = p.claims.filter((c) => c.elements?.length);
    page.add(`## ${inline(p.publication)} ${page.patent(p)}`, bullet(
      `${RIGHT_TYPE[p.type]}，原文语种 ${inline(p.language)}，公开号 ${p.publications.map(inline).join('、')}，[查看来源](<${p.url}>)`,
      ...[...groups.values()].sort((a, b) => LIGHT_ORDER[a.right.light] - LIGHT_ORDER[b.right.light]).map(({ right, countries }) => [
        `${countries.join('、')}：${lightText(right)}`,
        right.expiry && `预计 ${right.expiry} 到期`,
        right.note && inline(right.note),
        right.checkedBy && `官方查册：${[right.registerName, right.queryRef, right.checkedBy, right.checkedOn].filter(Boolean).map((x) => inline(x!)).join(' ')}`,
        right.light === 'WHITE' && '仅排除本件专利权利，仍须核对其他有效专利',
      ].filter(Boolean).join('；')),
      p.type === 'design' ? '外观设计，未筛查' : `${PARSE_STATE[p.parseState]}${p.problem ? `：${inline(currentWording(p.problem))}` : ''}`,
      p.sameModel && '同模型复核',
      p.scopeVsUs && `与美国版相比：${inline(p.scopeVsUs)}`,
      `说明书原文${!p.description ? '没有取到' : p.incomplete ? '不全' : '已取全'}`,
    ));
    if (split.length && p.parseState !== 'elements_done') page.add('以下技术特征是上一次拆解的结果，不参与比对。');
    for (const c of p.claims) {
      if (c.kind === 'dependent' || c.kind === 'deleted') continue;
      page.add(`### 权利要求 ${c.no}（${CLAIM_KIND[c.kind]}${c.confirmed ? '，人工确认' : ''}）[${p.id}#${c.no}]`, c.note && inline(c.note));
      if (!c.elements?.length) page.add(quote(c.text));
      else {
        page.add(c.elements.map((e) => [
          `- ${inline(e.feature)} [${inline(e.id)}]`, '', quote(e.quote, '  '), '',
          ...bullet(e.species.length > 0 && `具体结构：${e.species.map(inline).join('、')}`, `标准用语：${e.terms.map((t) => page.term(t)).join('、')}`).split('\n').map((l) => `  ${l}`),
        ].join('\n')).join('\n'));
      }
    }
    const rest = (['dependent', 'deleted'] as const).flatMap((kind) => { const list = p.claims.filter((c) => c.kind === kind); return list.length ? [`${CLAIM_KIND[kind]} ${list.map((c) => c.no).join('、')}`] : []; });
    if (rest.length) page.add(`其他权利要求：${rest.join('；')}`);
  }

  const ids = new Set(patents.map((p) => p.id));
  const related = page.view.knowledge.filter((k) => k.record.kind !== 'structure' && k.record.sources.some((s) => ids.has(s.split('#')[0]!)));
  page.add('## 相关设计知识', related.length ? related.map((k) => knowledgeItem(page, k)).join('\n') : '未录入。');
}
const RENDER = { status: statusPage, structure: structurePage, source: sourcePage };

export interface WikiPage {
  slug: string;
  title: string;
  body: string;
  /** 所引记录的编号和写页面时的校验值 */
  citations: { record: string; hash: string }[];
}
/** 按现在的记录写出全部页面 */
export function renderPages(records: Library): WikiPage[] {
  const library = mergedLibrary(records);
  const view = viewOf(library, records);
  return expectedPages(library).map((ref) => {
    const page = new Page(view, ref);
    RENDER[ref.kind](page);
    return page.row();
  });
}
