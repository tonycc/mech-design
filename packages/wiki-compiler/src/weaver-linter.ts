// 受控 Wiki 编译器：由记录直接渲染各国法律状态、形态学选型表和来源阅读页，并查出过期的页面。
// 页面供人和智能体阅读，专利比对和放行只读记录，不读这里。
// 内容只由记录决定：不写生成时间，不看当天日期，不用随 Node 版本变化的地区名称和排序

import { posix } from 'node:path';
import {
  CHOICE_NOTE, CLAIM_KIND, compareStructure, type CoverageRecord, explainLight, isChoice, KNOWLEDGE_KIND, type KnowledgeRecord, LIGHT_NAME, LIGHT_ORDER, OTHER_STATES, recordHash, requiresApproval, RIGHT_TYPE, type StructureTerm, termLabel, textHash, VERDICT_NAME, VERDICTS,
  withConfirmedKinds,
} from '@mech-design/shared';
import { checkLibrary, expandRights } from './check.ts';
import { citedBy, knowledgeHash, patentHash, validReview } from './content-hash.ts';
import { type Changes, inCopy, write } from './family-records.ts';
import { COMMON, type Family, type Library, type PatentFile, readLibrary } from './library.ts';
import { sourceState } from './source-basis.ts';
import { expectedPages, type Header, PAGE_NAME, type PageRef, readHeader, slugOf, withHeader } from './wiki-files.ts';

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
/** 国家在后面各列，第一行写明采集范围；连同采集范围各行都相同的国家才合成一列，未覆盖的不会与已采集的混在一起 */
function byCountry(head: string[], { all: countries, scope }: Columns, rows: { cells: string[]; at: (country: string) => string }[]): string {
  const groups = new Map<string, { names: string[]; cells: string[] }>();
  for (const c of countries) {
    const cells = [scope(c), ...rows.map((r) => r.at(c))];
    const key = JSON.stringify(cells);
    groups.set(key, { cells, names: [...(groups.get(key)?.names ?? []), columnName(c)] });
  }
  const columns = [...groups.values()];
  return table([...head, ...columns.map((c) => c.names.join('、'))], [{ cells: ['采集范围', ...head.slice(1).map(() => '')] }, ...rows].map((r, i) => [...r.cells, ...columns.map((c) => c.cells[i]!)]));
}
const bullet = (...items: (string | false | undefined)[]) => items.filter(Boolean).map((x) => `- ${x as string}`).join('\n');
const FOOT = '查出 0 件只表示库里没有，不代表没有风险。灯号按知识库的记录得出，不含本公司自行查册，只比字面，缺少要件的仍要看等同侵权。未经专利代理人审核，外观设计未筛查。';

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
    parseState: r.parse_state, problem: r.split_problem, sameModel: r.same_model_review, review: validReview(r, patentHash(patent)), slots: r.domain_slots, url: r.source_url, scopeVsUs: r.scope_vs_us,
    description: patent.text.description && textHash(patent.text.description), incomplete: patent.text.description_incomplete, rights, claims,
  };
  return { id: r.doc_id, ...content, hash: hashOf(content), explicit: new Set(r.rights.flatMap((x) => x.countries).filter((c) => c !== OTHER_STATES)), elements: r.independent_claims };
}
type PatentView = ReturnType<typeof patentView>;
type Knowledge = { id: string; hash: string; packageId: string; record: KnowledgeRecord; review: ReturnType<typeof validReview>; /** 所引的原文或各国比对结果变了，等着重新提炼 */ changed?: true; references: ReturnType<typeof citedBy> };

/** 全部记录整理成页面用的样子，各页共用 */
function viewOf(library: Library) {
  const families = library.families.map((family) => ({ family, patents: sortBy(family.patents.map(patentView), (p) => p.country, (p) => p.id) }));
  const knowledge = sortBy(library.knowledge.map(({ packageId, record }): Knowledge => {
    // source_basis 只用来看来源变没变，不算内容
    const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, source_basis: _basis, ...content } = record;
    const changed = sourceState(library, record)?.changed ? { changed: true as const } : {};
    const review = validReview(record, knowledgeHash(library, record));
    return { id: record.record_id, hash: hashOf({ content, review, ...changed }), packageId, record, review, ...changed, references: citedBy(library, record) };
  }), (k) => k.id);
  return {
    library, families, knowledge,
    publications: new Map(families.flatMap((f) => f.patents).map((p) => [p.id, p.publication])),
    terms: new Map([...library.vocabularies.values()].flatMap((v) => v.terms).map((t) => [t.id, t])),
    paths: new Map(expectedPages(library).map((p) => [slugOf(p), p.where])),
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
    this.cite(`term/${id}`, { name: term.name, short: term.short_name, candidate: term.candidate, includes: term.includes });
    return inline(termLabel(term));
  }
  domain(id: string): string {
    const name = this.view.library.vocabularies.get(id)?.name ?? id;
    this.cite(`domain/${id}`, { name });
    return inline(name);
  }
  slot(domain: string, id: string): string {
    const name = this.view.library.vocabularies.get(domain)?.componentSlots.find((s) => s.id === id)?.name ?? id;
    this.cite(`slot/${domain}/${id}`, { name });
    return inline(name);
  }
  link(text: string, slug: string): string {
    const to = this.view.paths.get(slug);
    return to ? `[${text}](<${posix.relative(posix.dirname(this.ref.where), to)}>)` : text;
  }
  toString(): string {
    const { kind, id, title } = this.ref;
    const records: Header['records'] = Object.fromEntries(sortBy(this.cited, ([k]) => k));
    return withHeader({ page: PAGE_NAME[kind], id, title, records }, `${this.parts.join('\n\n')}\n`);
  }
}

const lightText = ({ light, reason }: { light: keyof typeof LIGHT_NAME; reason: string }) => `${LIGHT_NAME[light]} ${reason}`;
/** 采集过并与官方库核对一致；有没有过有效期由看的人判断 */
const isCovered = (r: CoverageRecord) => r.official_check_result === '一致' && Boolean(r.checked_by);
interface Columns { named: string[]; all: string[]; scope: (country: string) => string }
/** 页面上逐列写出的国家：专利记录里点名的，和这些部位有采集记录的。其余欧洲生效国合成一列 */
function columnsOf(page: Page, domain: string, slots: string[], patents: PatentView[]): Columns {
  const records = page.view.library.coverage.filter((c) => c.packageId === domain && slots.includes(c.record.component_slot)).map((c) => c.record);
  const covered = records.map((r) => r.country);
  const named = sortBy(new Set([...patents.flatMap((p) => [...p.explicit]), ...covered]), (c) => c);
  const others = patents.some((p) => p.rights.some((r) => !named.includes(r.country)));
  const scope = (country: string) => {
    const found = slots.map((slot) => ({ slot, record: records.find((r) => r.component_slot === slot && r.country === country && isCovered(r)) }));
    const texts = found.map(({ record }) => (record ? `有效期至 ${record.valid_until}` : '未覆盖'));
    return new Set(texts).size === 1 ? texts[0]! : found.map(({ slot }, i) => `${page.slot(domain, slot)} ${texts[i]!}`).join('；');
  };
  return { named, all: [...named, ...(others ? [OTHER_STATES] : [])], scope };
}
const columnName = (c: string) => (c === OTHER_STATES ? '其他欧洲生效国' : c);
const inColumn = (p: PatentView, column: string, named: string[]) => p.rights.find((r) => (column === OTHER_STATES ? !named.includes(r.country) : r.country === column));

/** 各部位在各国有没有采集完。有效期只写日期，不判断今天有没有过 */
function coverage(page: Page, domain: string, slots: string[], countries: string[], heading: string) {
  page.add(`${heading} 采集范围`);
  for (const slot of slots) {
    const records = sortBy(page.view.library.coverage.filter((c) => c.packageId === domain && c.record.component_slot === slot).map((c) => c.record), (r) => r.country);
    const none = countries.filter((c) => !records.some((r) => r.country === c));
    if (slots.length > 1) page.add(`${heading}# ${page.slot(domain, slot)}`);
    page.add(bullet(
      ...records.map((r) => {
        const id = page.cite(`coverage/${domain}/${slot}/${r.country}`, r);
        const state = isCovered(r) ? `已采集，${inline(r.checked_by!)} 与官方库核对一致，有效期至 ${r.valid_until}，过期后为未覆盖`
          : r.official_check_result ? `未覆盖，与官方库核对${r.official_check_result}${r.official_check_note ? `：${inline(r.official_check_note)}` : ''}` : '未覆盖，还没有与官方库核对';
        return `${r.country}：${state}。检索式 ${inline(r.query)}，${inline(r.data_source)}，${r.searched_on} ${id}`;
      }),
      none.length > 0 && `${none.join('、')}：未覆盖，没有采集记录`,
      '没有列出的国家都未覆盖',
    ));
  }
}

function reviewText({ record, review, changed }: Knowledge): string {
  const approval = requiresApproval(record.kind);
  const reviewed = review.reviewedBy ? `${inline(review.reviewedBy)} ${approval ? '已审定' : '已核对'} ${review.reviewedOn}` : approval ? '未经人工核对，研发负责人未审定' : '未经人工核对';
  return changed ? `来源已变；${reviewed}` : reviewed;
}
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
      reviewText(k),
      r.metric !== undefined && r.value !== undefined && `${inline(r.metric)}：${r.value}${r.unit === '1' ? '' : ` ${r.unit}`}`,
      r.literal_check && `字面：${inline(r.literal_check)}`,
      r.kind === 'failure_mode' && `严重度：${r.severity ? inline(r.severity) : '未填写'}`,
      r.required_measure && `对应措施：${inline(r.required_measure)}`,
      `适用条件：${inline(r.conditions)}`,
      `可信程度：${inline(r.credibility)}`,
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

const inSlot = ({ family }: FamilyView, domain: string, slot?: string) => family.patents.some(({ record }) => (slot ? record.domain_slots[domain]?.includes(slot) : record.domain_slots[domain]?.length));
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
  const { packageId: domain } = page.ref;
  const slots = page.view.library.vocabularies.get(domain)!.componentSlots.map((s) => s.id);
  const families = page.view.families.filter((f) => inSlot(f, domain));
  const columns = columnsOf(page, domain, slots, families.flatMap((f) => f.patents));
  page.add(`# 各国法律状态：${page.domain(domain)}`, FOOT);
  coverage(page, domain, slots, columns.named, '##');
  page.add('## 专利');
  lights(page, families, columns);
}

function slotPage(page: Page) {
  const { packageId: domain, id: slot } = page.ref;
  const families = page.view.families.filter((f) => inSlot(f, domain, slot));
  const columns = columnsOf(page, domain, [slot], families.flatMap((f) => f.patents));
  const applies = page.view.knowledge.filter((k) => k.record.applies_to?.component_slots.includes(slot));
  const structures = applies.filter((k) => k.record.kind === 'structure' && k.packageId === domain);
  const failures = applies.filter((k) => k.record.kind === 'failure_mode' && (k.packageId === domain || k.packageId === COMMON));
  page.add(`# ${page.slot(domain, slot)}：${page.domain(domain)}`, FOOT);
  coverage(page, domain, [slot], columns.named, '##');

  page.add('## 结构选型');
  const patents = compared(families).map((x) => x.patent);
  const terms = termsFor(page.view, domain);
  const results = structures.map((k) => ({
    k,
    rows: patents.map((p) => ({
      p,
      // 全部确认失效的不比对
      result: p.rights.every((r) => r.light === 'WHITE') ? null : compareStructure(
        { structureTerms: k.record.structure_terms!, equivalenceRisk: k.record.equivalence_risk ?? null },
        { parseState: p.parseState, claims: p.claims.map((c) => ({ claimNo: c.no, kind: c.kind, elements: p.elements.find((x) => x.claim_no === c.no)?.elements ?? null })) }, terms),
    })),
  }));
  if (!structures.length) page.add('这个部位还没有录入结构方案。');
  else {
    page.add(byCountry(['结构'], columns, results.map(({ k, rows }) => {
      page.cited.set(k.id, k.hash);
      return { cells: [`${inline(k.record.statement)} [${k.id}]`], at: (c) => {
        const own = rows.flatMap(({ p, result }) => { const right = inColumn(p, c, columns.named); return right ? [right.light === 'WHITE' ? 'white' : result!.verdict] : []; });
        const count = (name: string, n: number) => (n ? [`${name} ${n} 件`] : []);
        return [...VERDICTS.flatMap((v) => count(VERDICT_NAME[v], own.filter((x) => x === v).length)), ...count('已查册失效', own.filter((x) => x === 'white').length)].join('；') || '没有查到专利';
      } };
    })));
  }
  for (const { k, rows } of results) {
    const { record: r } = k;
    const having = (presence: string) => sortBy(Object.entries(r.structure_terms!).filter(([, p]) => p === presence), ([id]) => id).map(([id]) => page.term(id)).join('、');
    const related = sortBy(r.related_records, (x) => x).flatMap((id) => page.view.knowledge.find((x) => x.id === id) ?? []);
    page.add(`### ${inline(r.statement)} [${k.id}]`, bullet(
      reviewText(k),
      having('yes') && `有：${having('yes')}`,
      having('no') && `没有：${having('no')}`,
      having('unclear') && `是否算有，须由代理人判断：${having('unclear')}`,
      r.equivalence_risk && `等同侵权风险：${inline(r.equivalence_risk)}`,
      `适用条件：${inline(r.conditions)}`,
      `可信程度：${inline(r.credibility)}`,
      `来源：${r.sources.map((s) => `[${s}]`).join('、')}`,
      ...related.map((x) => { page.cited.set(x.id, x.hash); return `${KNOWLEDGE_KIND[x.record.kind]}：${inline(x.record.statement)}（${reviewText(x)}）[${x.id}]`; }),
      !related.some((x) => x.record.kind === 'failure_mode') && '容易出的问题：未录入',
    ));
    if (rows.length) {
      page.add(table(['专利', '结果', '依据'], rows.map(({ p, result }) => [
        `${inline(p.publication)} ${page.patent(p)}`,
        result ? VERDICT_NAME[result.verdict] : '已查册失效，没有比对',
        result ? [
          ...result.claims.map((c) => `${c.terms.map((t) => page.term(t)).join('、')} [${p.id}#${c.claimNo}]`.trim()),
          ...(result.verdict === 'see_text' ? [p.parseState === 'elements_done' ? '没有可以比对的要件' : PARSE_STATE[p.parseState]] : []),
          ...(isChoice(result) ? [CHOICE_NOTE] : []),
          ...(result.equivalenceRisk ? ['等同侵权风险'] : []),
          ...(result.notCompared.length ? [`权利要求 ${result.notCompared.join('、')} 没有参与比对`] : []),
        ].join('；') : '',
      ])));
    }
  }

  page.add('## 失效模式', failures.length ? failures.map((k) => knowledgeItem(page, k)).join('\n') : '未录入。');
  page.add('## 相关专利');
  lights(page, families, columns);
}
/** 该品类和通用的全部用语。同一份清单反复使用，免得每次重算上下位关系 */
const termLists = new WeakMap<View, Map<string, StructureTerm[]>>();
function termsFor(view: View, domain: string): StructureTerm[] {
  const lists = termLists.get(view) ?? new Map<string, StructureTerm[]>();
  termLists.set(view, lists);
  if (!lists.has(domain)) lists.set(domain, [domain, COMMON].flatMap((d) => view.library.vocabularies.get(d)?.terms ?? []));
  return lists.get(domain)!;
}

const PARSE_STATE = { elements_done: '已拆解', not_split: '未拆解，没有参与比对', not_fetched: '未取到原文，不能判断是否落入', failed: '权利要求没有解析出来，不能判断是否落入' };

function sourcePage(page: Page) {
  const own = page.view.families.find((f) => f.family.record.family_id === page.ref.id)!;
  const { family, patents } = own;
  page.add(`# ${inline(family.record.title)} ${page.family(own)}`, FOOT);
  const slots = [...page.view.library.vocabularies].flatMap(([domain, v]) => v.componentSlots.filter((s) => inSlot(own, domain, s.id)).map((s) => `${page.domain(domain)} ${page.link(page.slot(domain, s.id), `slot/${domain}/${s.id}`)}`));
  page.add(bullet(`权利人：${inline(family.record.assignee_or_author)}`, `部位：${slots.join('、') || '没有标注'}`, `同族 ${patents.length} 件：${patents.map((p) => inline(p.publication)).join('、')}`));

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
        right.light === 'WHITE' && '仅排除本件专利权利，仍须核对同部位其他有效专利',
      ].filter(Boolean).join('；')),
      p.type === 'design' ? '外观设计，未筛查' : `${PARSE_STATE[p.parseState]}${p.problem ? `：${inline(p.problem)}` : ''}`,
      p.review.reviewedBy ? `${inline(p.review.reviewedBy)} 已核对 ${p.review.reviewedOn}` : '未经人工核对',
      p.sameModel && '同模型复核',
      p.scopeVsUs && `与美国版相比：${inline(p.scopeVsUs)}`,
      `说明书原文${!p.description ? '没有取到' : p.incomplete ? '不全' : '已取全'}`,
    ));
    if (split.length && p.parseState !== 'elements_done') page.add('以下要件是上一次拆解的结果，不参与比对。');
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
const RENDER = { status: statusPage, slot: slotPage, source: sourcePage };

/** 按现在的记录渲染全部页面，不读也不写 wiki/。文件 → 内容 */
export function renderPages(library: Library): Map<string, { ref: PageRef; content: string }> {
  const view = viewOf(library);
  return new Map(expectedPages(library).map((ref) => {
    const page = new Page(view, ref);
    RENDER[ref.kind](page);
    return [ref.where, { ref, content: page.toString() }];
  }));
}

export interface PageState {
  slug: string;
  packageId: string;
  title: string;
  where: string;
  /** wiki/ 里现在的内容；缺失的为空 */
  body: string;
  citations: { record: string; hash: string }[];
  /** 过期的原因；没有过期时为 undefined */
  stale?: string;
}

/**
 * 各页面现在的样子，library 须已通过检查。
 * 过期只有一个标准：与按现在的记录重新渲染的逐字不同；缺失、多余也算。头部的校验值只用来说明是哪条记录变了
 */
export function inspectPages(library: Library): PageState[] {
  const files = new Map(library.pages.map((p) => [p.where, p]));
  const states = [...renderPages(library).values()].map(({ ref, content }): PageState => {
    const body = files.get(ref.where)?.content ?? '';
    const [now, then] = [readHeader(content)!.records, readHeader(body)?.records];
    const state = { slug: slugOf(ref), packageId: ref.packageId, title: ref.title, where: ref.where, body, citations: Object.entries(then ?? {}).map(([record, hash]) => ({ record, hash })) };
    if (body === content) return state;
    const changed = then && sortBy(new Set([...Object.keys(now), ...Object.keys(then)]), (x) => x).filter((id) => now[id] !== then[id]);
    return { ...state, stale: !files.has(ref.where) ? '还没有生成' : changed?.length ? `记录已变：${changed.slice(0, 5).join('、')}${changed.length > 5 ? ` 等 ${changed.length} 条` : ''}` : '与按记录生成的内容不同' };
  });
  const expected = new Set(states.map((s) => s.where));
  const extra = library.pages.filter((p) => !expected.has(p.where)).map(({ where, packageId, content }): PageState => {
    const header = readHeader(content)!;
    return { slug: `extra/${where}`, packageId, title: header.title, where, body: content, citations: Object.entries(header.records).map(([record, hash]) => ({ record, hash })), stale: '记录里已经没有它的内容，重新生成时删去' };
  });
  return [...states, ...extra];
}
export const stalePages = (library: Library) => inspectPages(library).filter((p) => p.stale !== undefined);

/** 重新生成全部过期的页面须改哪些文件；没有变化的不列 */
export function pageChanges(library: Library): Changes {
  const pages = renderPages(library);
  return new Map(stalePages(library).map(({ where }) => [where, pages.get(where)?.content ?? null]));
}

/** 直接写入文件，不发布；记录有错误时不动。只用于还没有导入的目录，返回改了几页 */
export function writePages(root: string): number {
  const library = readLibrary(root);
  if (checkLibrary(library).some((i) => i.level === 'error')) return 0;
  const changes = pageChanges(library);
  write(root, changes);
  return changes.size;
}

/**
 * 改动记录时，连同因此变化的页面一起写。只比改动前后渲染的结果，这次没有影响到的页面不动。
 * 影响到的页面，文件与改动前渲染的不同，就是人改过它或它引用的记录：保留原文件，仍为过期，等人点“重新生成”
 */
export function withPages(root: string, changes: Changes): Changes {
  if (!changes.size) return changes;
  const library = readLibrary(root);
  const files = new Map(library.pages.map((p) => [p.where, p.content]));
  const before = renderPages(library);
  const after = inCopy(root, (copy) => {
    write(copy, changes);
    return renderPages(readLibrary(copy));
  });
  const all: Changes = new Map(changes);
  for (const where of new Set([...before.keys(), ...after.keys()])) {
    const [last, next] = [before.get(where)?.content ?? null, after.get(where)?.content ?? null];
    const now = files.get(where) ?? null;
    if (next === last || next === now) continue;
    // 缺失的没有内容可保留，直接补上
    if (now === null || now === last) all.set(where, next);
  }
  return all;
}
