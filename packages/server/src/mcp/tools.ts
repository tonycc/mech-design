// 开放给第三方工具的 4 个只读查询，和一个只能新增报错的工具。每次查询在同一份快照里读完，灯号、比对结果与门户用同一套函数算出

import { CHOICE_NOTE, cautionOf, currentWording, explainLight, isChoice, Jurisdiction, KNOWLEDGE_KINDS, type McpQueryName, type McpToolName, MCP_TOOLS, ReportCreate, STATUS_LIGHTS, VERDICT_NAME } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Db, UserError } from '../db/client.ts';
import { countUnchecked } from '../db/coverage.ts';
import { countUnplaced } from '../db/fetching.ts';
import { disabledIds, inUse } from '../db/overrides.ts';
import { patentsInSlots } from '../db/patents.ts';
import { findFailures, getPatent, vocabulariesOf } from '../db/portal.ts';
import { findOwners } from '../db/renamed.ts';
import { createReport, openReports } from '../db/reports.ts';
import { designKnowledge, patentDocuments, patentRights } from '../db/schema.ts';
import { searchLibrary } from '../db/search.ts';
import { snapshot, type Tx } from '../db/snapshot.ts';
import { describeSources } from '../db/sources.ts';
import { mcpTokenOwner, storable } from '../db/mcp-tokens.ts';
import { findStructuresIn } from '../db/structures.ts';
import { getWikiPage } from '../db/wiki.ts';
import { architecturesOf, checkSlots, citedDocs, COMMON_OUTPUT, coverageOf, groupRights, KnowledgeFacts, knowledgeFacts, legalStatus, NOTICE, type OpenReports, PatentFacts, patentFacts, patentPendingFacts, reportFacts, reportsOn, type Vocabularies, vocabularyOf } from './facts.ts';
import { isAbout, openPending, patentPending, type Pending, pendingArchitectures, PendingFacts, pendingFacts, pendingMatcher, pendingSources, slotsOf, UnplacedFacts, unplacedFacts } from './pending.ts';

export interface ToolContext {
  db: Db;
  /** 没有采集功能时查不到还没标注部位的家族 */
  collection: boolean;
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  today: () => string;
}
interface Read { tx: Tx; vocabularies: Vocabularies; on: string; /** 本地停用的知识编号 */ disabled: Set<string>; /** 还没有处理完的报错 */ reports: OpenReports; /** 等人处理、还没有发布的设计知识 */ pending: Pending[]; /** 没有采集功能时，没有待处理的内容 */ collection: boolean }

const Id = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1).max(200);
const countries = z.array(Jurisdiction).max(50).transform((list) => [...new Set(list)]);
const Countries = countries.default([]).describe('生产国和销售国的两位代码，如 ["CN","US"]；欧洲写具体国家，不写 EP。不填就无法判断有没有未覆盖的地方');
const Domain = Id.describe('品类编号，用 navigate_domain_wiki 查');

/** 没有写在 schema 里的参数一律拒绝，如 brief_id */
const define = <I extends z.ZodObject, O extends z.ZodRawShape>(tool: {
  description: string;
  input: I;
  output: O;
  run: (read: Read, input: z.output<I>) => Promise<{ areas: { domain: string; slots: string[] }[]; result: z.input<z.ZodObject<O>> }>;
}) => tool;

const { searchText: _, ...knowledgeColumns } = getTableColumns(designKnowledge);
const allSlots = (vocabularies: Vocabularies) => vocabularies.map((v) => ({ domain: v.domainId, slots: v.componentSlots }));
/** 在同一份快照里调用门户的查询 */
const within = (tx: Tx) => tx as unknown as Db;
const PUBLIC_KIND = z.enum(KNOWLEDGE_KINDS);

const fetchFtoSet = define({
  description: '列出一个品类在指定国家的全部发明和实用新型专利，按部位查，不截断，不含已确认失效的。只返回清单，权利要求用 get_source_evidence_detail 按 doc_id 分批读取。查出 0 件不等于没有风险，须同时说明 uncovered。',
  input: z.strictObject({
    domain: Domain,
    countries: countries.refine((c) => c.length > 0, '请至少填写一个国家').describe('生产国和销售国的两位代码，如 ["CN","US"]；欧洲写具体国家，不写 EP'),
    component_slots: z.array(Id).max(50).default([]).describe('部位编号；不填就查该品类的全部部位'),
    keywords: Text.optional().describe('多个词用空格分开。只把命中的家族标出并排在前面，不会去掉其他专利'),
  }),
  output: {
    domain: z.string(),
    countries: z.array(z.string()),
    component_slots: z.array(z.string()),
    total: z.number().int().describe('专利件数，已全部列出'),
    families: z.array(z.strictObject({
      family_id: z.string(), title: z.string(), assignee: z.string(),
      matches_keywords: z.boolean().optional(),
      patents: z.array(z.strictObject({
        doc_id: z.string(), publication: z.string(), right_type: z.string(),
        split: z.boolean().describe('是否已拆成技术特征；false 的须看原文'),
        pending: patentPendingFacts,
        ...reportFacts, legal_status: legalStatus,
      })),
    })),
    confirmed_expired: z.number().int().describe('经查册确认失效、没有列出的件数；失效只排除本件专利权利'),
    designs_not_screened: z.number().int().describe('没有筛查的外观设计件数'),
    unplaced_families: z.array(UnplacedFacts).describe('该品类里还没有标注部位的家族，不分国家和部位全部列出，不计入 total；可能与所查的部位有关，须一并提示'),
    message: z.string().optional(),
  },
  run: async ({ tx, vocabularies, on, reports, collection }, input) => {
    const vocabulary = vocabularyOf(vocabularies, input.domain);
    if (!vocabulary.componentSlots.length) throw new UserError(`${input.domain} 是各品类通用的部分，没有部位和专利清单，请选具体品类`);
    checkSlots(vocabulary, input.component_slots);
    const slots = input.component_slots.length ? [...new Set(input.component_slots)] : vocabulary.componentSlots;
    const rows = await patentsInSlots(tx, { domain: input.domain, slots, countries: input.countries });
    const screened = rows.filter((r) => r.patent.patentRightType !== 'design');
    const listed = screened.filter((r) => r.light !== 'WHITE');
    const matched = input.keywords ? new Set((await searchLibrary(within(tx), { text: input.keywords, countries: [], on })).families.map((f) => f.familyId)) : undefined;
    const docs = new Set(listed.map((r) => r.patent.docId));
    const unfinished = await patentPending(tx, [...docs]);
    const families = [...new Set(listed.map((r) => r.patent.familyId))].map((familyId) => {
      const own = listed.filter((r) => r.patent.familyId === familyId);
      const patents = [...new Map(own.map((r) => [r.patent.docId, r.patent])).values()];
      return {
        family_id: familyId, title: patents[0]!.title, assignee: patents[0]!.assigneeOrAuthor,
        ...(matched ? { matches_keywords: matched.has(familyId) } : {}),
        patents: patents.map((p) => ({
          doc_id: p.docId, publication: p.effectivePublication, right_type: p.patentRightType, split: p.parseState === 'elements_done', pending: unfinished.get(p.docId) ?? [], ...reportsOn(reports, p.docId),
          legal_status: groupRights(own.filter((r) => r.patent.docId === p.docId).map((r) => ({ country: r.right.country, light: r.light, reason: r.reason }))),
        })),
      };
    }).sort((a, b) => Number(b.matches_keywords ?? false) - Number(a.matches_keywords ?? false));
    return {
      areas: [{ domain: input.domain, slots }],
      result: {
        domain: input.domain, countries: input.countries, component_slots: slots, total: docs.size, families,
        // 在所查国家全部失效的才没有列出
        confirmed_expired: new Set(screened.filter((r) => r.light === 'WHITE' && !docs.has(r.patent.docId)).map((r) => r.patent.docId)).size,
        designs_not_screened: new Set(rows.filter((r) => r.patent.patentRightType === 'design').map((r) => r.patent.docId)).size,
        unplaced_families: collection ? await unplacedFacts(tx, input.domain) : [],
        ...(docs.size ? {} : { message: '没有记录。不代表没有风险，请看 uncovered' }),
      },
    };
  },
});

const PAGE_SIZE = 50;
const queryEvidences = define({
  description: '查设计知识：机理、设计基线、材料、公差、失效模式、规避参考、术语和结构方案。可以按文字、种类、部位和数值范围查，条件之间是“并且”。没有通过检查、还没有发布的也返回，单独列在 pending_records。',
  input: z.strictObject({
    domain: Domain.optional().describe('品类编号；不填就查所有品类'),
    query: Text.optional().describe('中、日、韩、英文都可以，多个词用空格分开，须全部命中；查不到时减少词再试。也可以写故障现象'),
    kinds: z.array(PUBLIC_KIND).max(20).default([]).describe('不填就查全部种类'),
    component_slot: Id.optional().describe('部位编号；没有标注部位的记录一并返回，排在后面'),
    sub_architecture: Id.optional().describe('子构型编号，见记录的 sub_architectures；没有限定子构型的记录一并返回，排在后面'),
    metric_ranges: z.array(z.strictObject({ metric: Id, unit: Id, min: z.number().optional(), max: z.number().optional() })).max(10).default([]).describe('只取有数值且在范围内的；单位须与记录相同，不换算'),
    countries: Countries,
    offset: z.number().int().min(0).max(1_000_000).default(0).describe('接着读时填上次返回的 next_offset'),
  }),
  output: {
    total: z.number().int().describe('已发布的条数'),
    records: z.array(KnowledgeFacts).describe('已发布的'),
    pending_total: z.number().int().describe('待处理的条数，接着 records 往后翻页'),
    pending_records: z.array(PendingFacts).describe('没有通过检查、还没有发布的；引用时须写明“待处理”和原因，不能当作已确认的知识'),
    next_offset: z.number().int().nullable().describe('不为 null 表示后面还有，没有读完'),
    cited_patents: z.array(PatentFacts).describe('这些结论所引的专利'),
    message: z.string().optional(),
  },
  run: async ({ tx, vocabularies, on, disabled, reports, pending }, input) => {
    if (input.domain) vocabularyOf(vocabularies, input.domain);
    if (input.component_slot) {
      if (!input.domain) throw new UserError('按部位查须同时填写 domain');
      checkSlots(vocabularyOf(vocabularies, input.domain), [input.component_slot]);
    }
    let found = await tx.select(knowledgeColumns).from(designKnowledge).where(inUse).orderBy(designKnowledge.recordId);
    if (input.query) {
      const search = await searchLibrary(within(tx), { text: input.query, countries: [], on });
      const failures = await findFailures(within(tx), { text: input.query, countries: [], on });
      const order = new Map([...search.structures, ...search.knowledge, ...failures.failureModes].map((k, i) => [k.recordId, i]));
      found = found.filter((k) => order.has(k.recordId)).sort((a, b) => order.get(a.recordId)! - order.get(b.recordId)!);
    }
    if (input.sub_architecture) {
      const known = [...new Set((await tx.select({ subArchitecture: designKnowledge.subArchitecture, appliesTo: designKnowledge.appliesTo }).from(designKnowledge).where(inUse)).flatMap(architecturesOf))].sort();
      if (!known.includes(input.sub_architecture)) throw new UserError(`没有子构型 ${input.sub_architecture}；${known.length ? `可选：${known.join('、')}` : '现有记录都没有限定子构型'}`);
    }
    const inRange = (k: (typeof found)[number]) => input.metric_ranges.every((r) => k.metric === r.metric && k.unit === r.unit && k.value !== null && k.value >= (r.min ?? -Infinity) && k.value <= (r.max ?? Infinity));
    // 没有标注的不等于不适用，去掉就像是没有录入
    const fits = (asked: string | undefined, marked: string[]) => !asked || !marked.length || marked.includes(asked);
    const unmarked = (k: (typeof found)[number]) => Number(!!input.component_slot && !k.appliesTo?.component_slots.length) + Number(!!input.sub_architecture && !architecturesOf(k).length);
    const matched = found.filter((k) => (!input.domain || k.domainId === input.domain || k.domainId === 'common')
      && (!input.kinds.length || input.kinds.includes(k.kind))
      && fits(input.component_slot, k.appliesTo?.component_slots ?? []) && fits(input.sub_architecture, architecturesOf(k))
      && inRange(k)).sort((a, b) => unmarked(a) - unmarked(b));
    const says = input.query ? pendingMatcher(input.query, vocabularies.flatMap((v) => v.structureTerms), vocabularies) : () => true;
    const known = new Set(matched.map((k) => k.recordId));
    // 单位写法认不出、数值没有读出的，不能判断在不在范围内，照样列出
    const mayBeInRange = ({ draft: { record } }: Pending) => input.metric_ranges.every((r) => record.metric === r.metric && (record.value === undefined || record.unit !== r.unit || (record.value >= (r.min ?? -Infinity) && record.value <= (r.max ?? Infinity))));
    // 要换掉已查到的那一条的，文字对不上也列出，免得只看到旧的
    const waiting = pending.filter((p) => isAbout(p, new Set(), known) || ((!input.domain || p.draft.domain === input.domain || p.draft.domain === 'common')
      && (!input.kinds.length || (input.kinds as string[]).includes(p.draft.record.kind))
      && fits(input.component_slot, slotsOf(p)) && fits(input.sub_architecture, pendingArchitectures(p)) && mayBeInRange(p) && says(p)));
    const shown = matched.slice(input.offset, input.offset + PAGE_SIZE);
    const start = Math.max(0, input.offset - matched.length);
    const held = waiting.slice(start, start + PAGE_SIZE - shown.length);
    const next = input.offset + shown.length + held.length;
    return {
      areas: input.domain ? [{ domain: input.domain, slots: input.component_slot ? [input.component_slot] : vocabularyOf(vocabularies, input.domain).componentSlots }] : allSlots(vocabularies),
      result: {
        total: matched.length, records: (await describeSources(tx, shown)).map((k) => knowledgeFacts(k, vocabularies, disabled, reports)),
        pending_total: waiting.length, pending_records: await pendingFacts(tx, held, vocabularies),
        next_offset: next < matched.length + waiting.length ? next : null, cited_patents: await patentFacts(tx, citedDocs([...shown, ...held.map((p) => ({ sources: pendingSources(p) }))]), reports),
        ...(matched.length ? {} : waiting.length ? { message: `没有已发布的记录，另有 ${waiting.length} 条待处理，见 pending_records` } : { message: '没有记录。没有符合全部条件的，可以减少条件再查；不要用自己的知识补成库里的结论' }),
      },
    };
  },
});

const DESCRIPTION_PART = 20_000;
const Claim = z.strictObject({
  claim_no: z.number().int(), kind: z.string().describe('to_confirm 表示类型待人工确认，可能是独立、从属或引用其他主题'), refers_to: z.array(z.number().int()), text: z.string().describe('该国原文，逐字引用，不要改写'),
  elements: z.array(z.strictObject({ id: z.string(), quote: z.string(), feature: z.string(), terms: z.array(z.string()), species: z.array(z.string()) })).nullable().describe('拆解出的技术特征；null 表示没有拆解，或正在等待重新拆解，须直接看原文'),
});
const readDetail = define({
  description: '按编号读取专利的权利要求原文与技术特征、说明书和法律状态，或一条设计知识的全文与来源。专利可以填 doc_id 或公开号。侵权判断须逐国看该国自己的原文。',
  input: z.strictObject({
    doc_ids: z.array(Id).max(10, '一次最多 10 件，请分批读取').default([]).describe('专利编号或公开号，一次最多 10 件'),
    record_ids: z.array(Id).max(50, '一次最多 50 条，请分批读取').default([]).describe('设计知识编号，一次最多 50 条'),
    include_dependent_claims: z.boolean().default(false).describe('是否带上从属权利要求'),
    include_description: z.boolean().default(false).describe('是否带上说明书；一次只能读一件专利的'),
    description_offset: z.number().int().min(0).max(100_000_000).default(0).describe('接着读说明书时填上次返回的 next_offset'),
    countries: Countries,
  }).refine((i) => i.doc_ids.length + i.record_ids.length > 0, '请填写 doc_ids 或 record_ids'),
  output: {
    patents: z.array(z.strictObject({
      ...PatentFacts.shape,
      publications: z.array(z.string()), assignee: z.string(), language: z.string(), source_url: z.string(),
      split: z.boolean().describe('是否已拆成技术特征'), split_problem: z.string().nullable(),
      claims: z.array(Claim), omitted_claims: z.array(z.number().int()).describe('没有列出的从属权利要求编号'),
      family_members: z.array(z.string()), design_knowledge: z.array(z.string()).describe('出自本家族的设计知识编号'),
      description: z.strictObject({ text: z.string(), total_length: z.number().int(), next_offset: z.number().int().nullable(), complete: z.boolean().describe('公开源的说明书是否完整') }).optional(),
    })),
    records: z.array(KnowledgeFacts),
    pending_records: z.array(PendingFacts).describe('出自这些专利家族、或与所查设计知识有关，但没有通过检查、还没有发布的；引用时须写明“待处理”和原因'),
    cited_patents: z.array(PatentFacts),
    unplaced_families: z.array(UnplacedFacts).describe('所查的公开号属于这些家族，但还没有标注部位、没有写入知识库'),
    not_found: z.array(z.string()).describe('库里没有记录的编号'),
    message: z.string().optional(),
  },
  run: async ({ tx, vocabularies, disabled, reports, pending, collection }, input) => {
    const owners = await findOwners(tx, input.doc_ids);
    const ids = [...new Set(input.doc_ids.flatMap((id) => owners.get(id) ?? []))];
    if (input.include_description && ids.length !== 1) throw new UserError('读说明书时一次只能填一件专利');
    const facts = new Map((await patentFacts(tx, ids, reports)).map((p) => [p.doc_id, p]));
    const patents = [];
    for (const id of ids) {
      const { patent, claims, members, knowledge } = (await getPatent(within(tx), id))!;
      const shown = claims.filter((c) => input.include_dependent_claims || c.kind !== 'dependent');
      const end = input.description_offset + DESCRIPTION_PART;
      patents.push({
        ...facts.get(id)!, publications: patent.publications, assignee: patent.assigneeOrAuthor, language: patent.textLanguage, source_url: patent.sourceUrl,
        split: patent.parseState === 'elements_done', split_problem: patent.splitProblem && currentWording(patent.splitProblem),
        claims: shown.map((c) => ({ claim_no: c.claimNo, kind: c.kind, refers_to: c.refersTo, text: c.text, elements: patent.parseState === 'elements_done' ? c.elements : null })),
        omitted_claims: claims.filter((c) => !shown.includes(c)).map((c) => c.claimNo),
        family_members: members.map((m) => m.docId), design_knowledge: knowledge.map((k) => k.recordId),
        ...(input.include_description ? { description: { text: patent.description.slice(input.description_offset, end), total_length: patent.description.length, next_offset: end < patent.description.length ? end : null, complete: patent.descriptionComplete && patent.description !== '' } } : {}),
      });
    }
    const rows = input.record_ids.length ? await tx.select(knowledgeColumns).from(designKnowledge).where(and(inUse, inArray(designKnowledge.recordId, input.record_ids))).orderBy(designKnowledge.recordId) : [];
    const missing = [...input.doc_ids.filter((id) => !owners.get(id)?.length), ...input.record_ids.filter((id) => !rows.some((k) => k.recordId === id))];
    const wanted = new Set(missing.map((id) => id.toUpperCase()));
    const unplaced = collection && missing.length ? (await unplacedFacts(tx)).filter((f) => [f.family_id, ...f.publications].some((x) => wanted.has(x.toUpperCase()))) : [];
    const placed = new Set(unplaced.flatMap((f) => [f.family_id, ...f.publications].map((x) => x.toUpperCase())));
    const absent = missing.filter((id) => !placed.has(id.toUpperCase()));
    const family = new Set(patents.flatMap((x) => [x.doc_id, ...x.family_members]));
    const asked = new Set(rows.map((k) => k.recordId));
    const held = pending.filter((p) => isAbout(p, family, asked));
    const slots = new Map<string, Set<string>>();
    const mark = (domain: string, list: string[]) => slots.set(domain, new Set([...(slots.get(domain) ?? []), ...list]));
    if (ids.length) {
      // 部位标在家族里的任一件上，整个家族都算
      const families = [...facts.values()].map((p) => p.family_id);
      for (const { domainSlots } of await tx.select({ domainSlots: patentDocuments.domainSlots }).from(patentDocuments).where(inArray(patentDocuments.familyId, families))) for (const [domain, list] of Object.entries(domainSlots)) mark(domain, list);
    }
    for (const k of rows) if (k.domainId !== 'common') mark(k.domainId, k.appliesTo?.component_slots ?? vocabularyOf(vocabularies, k.domainId).componentSlots);
    return {
      areas: [...slots].map(([domain, list]) => ({ domain, slots: [...list] })),
      result: {
        patents, records: (await describeSources(tx, rows)).map((k) => knowledgeFacts(k, vocabularies, disabled, reports)), pending_records: await pendingFacts(tx, held, vocabularies),
        cited_patents: await patentFacts(tx, citedDocs([...rows, ...held.map((p) => ({ sources: pendingSources(p) }))]).filter((id) => !facts.has(id)), reports), unplaced_families: unplaced,
        not_found: absent, ...(absent.length ? { message: `没有记录：${absent.join('、')}` } : {}),
      },
    };
  },
});

const ENTRY = { catalog: '目录', slot: '部位页', status: '各国法律状态', source: '专利家族' } as const;
const Page = z.strictObject({
  title: z.string(),
  body: z.string().nullable().describe('页面正文；null 时原因见 body_note'),
  body_note: z.string().nullable().describe('正文与现在的结论不一致的地方，以这里和 patents 为准'),
  records: z.array(z.string()).describe('正文所引记录的编号'),
});
const Structure = z.strictObject({
  record_id: z.string(), name: z.string(), ...reportFacts,
  results: z.array(z.strictObject({
    doc_id: z.string(), publication: z.string(), countries: z.array(z.string()), light: z.enum(STATUS_LIGHTS), status: z.string(),
    result: z.string().describe('只比字面；“缺少技术特征”的仍要看等同侵权'),
    claims: z.array(z.strictObject({ claim_no: z.number().int(), terms: z.array(z.string()) })).describe('得出这个结果的权利要求和用语'),
    note: z.string().nullable().describe('结果的限定说明，引用结果时一并写出'),
    not_compared: z.array(z.number().int()).describe('没有参与比对的权利要求，须看原文'),
  })),
  failure_modes: z.array(z.string()),
});
const navigate = define({
  description: '读品类目录和知识页面。先不填参数，列出所有品类及其部位；再填 domain 看该品类的专利家族；entry_type 填 slot、status 或 source 读具体页面。部位页填了 countries 时，同时返回各种结构对照所选国家专利的结果。',
  input: z.strictObject({
    domain: Domain.optional().describe('品类编号；不填就列出所有品类及其部位'),
    entry_type: z.enum(['catalog', 'slot', 'status', 'source']).default('catalog').describe(Object.entries(ENTRY).map(([k, v]) => `${k} ${v}`).join('，')),
    slug: Id.optional().describe('slot 填部位编号，source 填专利家族编号'),
    countries: Countries,
  }),
  output: {
    domains: z.array(z.strictObject({
      domain: z.string(), name: z.string(),
      component_slots: z.array(z.strictObject({ id: z.string(), name: z.string() })), symptoms: z.array(z.string()),
      family_count: z.number().int(),
      families: z.array(z.strictObject({ family_id: z.string(), title: z.string(), assignee: z.string() })).optional().describe('填了 domain 才列出'),
    })).optional(),
    page: Page.optional(),
    structures: z.array(Structure).optional(),
    patents: z.array(PatentFacts).describe('涉及的专利，灯号以这里为准'),
    records: z.array(z.strictObject({ record_id: z.string(), caution: z.string().nullable().describe('不为 null 时，引用这一条须原样写出'), ...reportFacts })).describe('涉及的设计知识'),
    pending_total: z.number().int().describe('同一范围里没有通过检查、还没有发布的设计知识条数，页面正文里没有它们；不为 0 时用 query_domain_evidences 读取 pending_records'),
    message: z.string().optional(),
  },
  run: async ({ tx, vocabularies, on, disabled, reports, pending }, { domain, entry_type, slug, countries }) => {
    if (domain === undefined && entry_type !== 'catalog') throw new UserError(`读${ENTRY[entry_type]}须填写 domain`);
    if (domain !== undefined) vocabularyOf(vocabularies, domain);
    const documents = await tx.select({ docId: patentDocuments.docId, familyId: patentDocuments.familyId, title: patentDocuments.title, assignee: patentDocuments.assigneeOrAuthor, slots: patentDocuments.domainSlots }).from(patentDocuments).orderBy(patentDocuments.familyId, patentDocuments.docId);
    const familiesIn = (d: string, slot?: string) => new Set(documents.filter((p) => (slot ? p.slots[d]?.includes(slot) : p.slots[d]?.length)).map((p) => p.familyId));
    const docsOf = (families: Set<string>) => documents.filter((d) => families.has(d.familyId)).map((d) => d.docId);
    if (entry_type === 'catalog') {
      if (slug !== undefined) throw new UserError('看目录不用填 slug；读具体页面请填写 entry_type');
      const listed = vocabularies.filter((v) => domain === undefined || v.domainId === domain);
      return {
        areas: listed.map((v) => ({ domain: v.domainId, slots: v.componentSlots })),
        result: {
          domains: listed.map((v) => {
            const families = familiesIn(v.domainId);
            const heads = new Map(documents.filter((d) => families.has(d.familyId)).map((d) => [d.familyId, { family_id: d.familyId, title: d.title, assignee: d.assignee }]));
            return {
              domain: v.domainId, name: v.name, component_slots: v.componentSlots.map((id) => ({ id, name: v.slotNames[id] ?? id })), symptoms: v.symptomTags.map((s) => s.name), family_count: families.size,
              ...(domain === undefined ? {} : { families: [...heads.values()] }),
            };
          }),
          patents: domain === undefined ? [] : await patentFacts(tx, docsOf(familiesIn(domain)), reports),
          records: domain === undefined ? [] : await recordFacts(tx, eq(designKnowledge.domainId, domain), reports),
          pending_total: pending.filter((p) => domain === undefined || p.draft.domain === domain).length,
        },
      };
    }

    const vocabulary = vocabularyOf(vocabularies, domain!);
    if (entry_type === 'status' ? slug !== undefined && slug !== domain : !slug) throw new UserError(entry_type === 'status' ? '各国法律状态不用填 slug' : `请在 slug 填写${entry_type === 'slot' ? '部位' : '专利家族'}编号`);
    if (entry_type === 'slot') checkSlots(vocabulary, [slug!]);
    if (entry_type === 'source' && !familiesIn(domain!).has(slug!)) throw new UserError(`${domain!} 里没有专利家族 ${slug!}`);
    const families = entry_type === 'source' ? new Set([slug!]) : familiesIn(domain!, entry_type === 'slot' ? slug : undefined);
    const page = await getWikiPage(within(tx), { domain: domain!, kind: entry_type, id: slug ?? domain! });
    const cited = page?.citations.map((c) => c.record) ?? [];
    const withheld = cited.some((id) => disabled.has(id));
    const patents = await patentFacts(tx, docsOf(families), reports);
    const slots = entry_type === 'slot' ? [slug!] : entry_type === 'status' ? vocabulary.componentSlots
      : [...new Set(documents.filter((d) => d.familyId === slug).flatMap((d) => d.slots[domain!] ?? []))];
    const compared = entry_type === 'slot' && countries.length ? await findStructuresIn(tx, { domain: domain!, slots, countries, on }) : null;
    const structures = compared?.structures.map((s) => ({
      record_id: s.structure.recordId, name: s.structure.statement, ...reportsOn(reports, s.structure.recordId),
      results: groupResults(s.results, vocabularies), failure_modes: s.related.filter((k) => k.kind === 'failure_mode').map((k) => k.recordId),
    }));
    const notes = page ? await differences(tx, page, patents.map((p) => p.doc_id), reports) : [];
    return {
      areas: [{ domain: domain!, slots }],
      result: {
        ...(page ? {
          page: {
            title: page.title,
            // 正文由记录编译，不知道客户停用了哪些；挑不干净，所以整页不给
            body: withheld ? null : page.body,
            body_note: [...(withheld ? ['正文引用了已不采用的内容，没有返回。请用 query_domain_evidences 和 fetch_jurisdiction_fto_set 分别查询'] : []), ...notes].join('\n') || null,
            records: cited.filter((id) => !disabled.has(id)),
          },
        } : { message: '这一页还没有生成' }),
        ...(structures ? { structures } : {}),
        patents,
        records: cited.length ? await recordFacts(tx, inArray(designKnowledge.recordId, cited), reports) : [],
        pending_total: pending.filter((p) => entry_type === 'source' ? isAbout(p, new Set(docsOf(families)), new Set()) : p.draft.domain === domain && (entry_type !== 'slot' || !slotsOf(p).length || slotsOf(p).includes(slug!))).length,
      },
    };
  },
});

const recordFacts = async (tx: Tx, where: ReturnType<typeof eq>, reports: OpenReports) =>
  (await tx.select({ id: designKnowledge.recordId, kind: designKnowledge.kind }).from(designKnowledge).where(and(inUse, where)).orderBy(designKnowledge.recordId))
    .map((k) => ({ record_id: k.id, caution: cautionOf(k.kind), ...reportsOn(reports, k.id) }));

type Results = Awaited<ReturnType<typeof findStructuresIn>>['structures'][number]['results'];
/** 同一件专利在各国的比对结果相同，只按灯号分开 */
function groupResults(results: Results, vocabularies: Vocabularies): z.input<typeof Structure>['results'] {
  const names = new Map(vocabularies.flatMap((v) => v.structureTerms).map((t) => [t.id, t.short_name ?? t.name]));
  const groups = new Map<string, z.input<typeof Structure>['results'][number]>();
  for (const r of results) {
    const key = JSON.stringify([r.docId, r.light, r.reason]);
    const own = groups.get(key) ?? {
      doc_id: r.docId, publication: r.effectivePublication, countries: [], light: r.light, status: r.reason,
      result: r.comparison ? VERDICT_NAME[r.comparison.verdict] : '已查册失效，没有比对',
      claims: r.comparison?.claims.map((c) => ({ claim_no: c.claimNo, terms: c.terms.map((t) => names.get(t) ?? t) })) ?? [],
      note: r.comparison ? (r.comparison.equivalenceRisk ?? (isChoice(r.comparison) ? CHOICE_NOTE : null)) : null, not_compared: r.comparison?.notCompared ?? [],
    };
    own.countries.push(r.country);
    groups.set(key, own);
  }
  return [...groups.values()];
}

/** 正文里的灯号由记录算出，没有计入客户查册；不同的逐条写明 */
async function differences(tx: Tx, page: { citations: { record: string }[] }, docIds: string[], reports: OpenReports): Promise<string[]> {
  const cited = new Set(page.citations.map((c) => c.record));
  const shown = docIds.filter((id) => cited.has(id));
  if (!shown.length) return [];
  const now = await patentFacts(tx, shown, reports);
  const documents = new Map((await tx.select({ id: patentDocuments.docId, parseState: patentDocuments.parseState }).from(patentDocuments).where(inArray(patentDocuments.docId, shown))).map((d) => [d.id, d]));
  const before = new Map((await tx.select().from(patentRights).where(inArray(patentRights.docId, shown))).map((r) => [`${r.docId} ${r.country}`, explainLight(documents.get(r.docId)!, r)]));
  const lines = now.flatMap((p) => p.legal_status.flatMap(({ countries, light, status }) => {
    const changed = countries.filter((c) => { const old = before.get(`${p.doc_id} ${c}`)!; return old.light !== light || old.reason !== status; });
    return changed.length ? [`${p.publication} 在 ${changed.join('、')} 为 ${light}：${status}`] : [];
  }));
  return lines.length ? ['以下灯号与正文不同，以这里为准，正文中涉及它们的件数和比对也随之变化：', ...lines] : [];
}

const TOOLS = { fetch_jurisdiction_fto_set: fetchFtoSet, query_domain_evidences: queryEvidences, get_source_evidence_detail: readDetail, navigate_domain_wiki: navigate } satisfies Record<McpQueryName, unknown>;

const REPORT = {
  description: '报告一条内容的错误，由平台负责人处理；不会改动知识库。只在提问的人指出哪里不对时用：先把记录编号和问题写给他看，他确认后才提交。问题里只写这条内容哪里不对，不写未公开的方案、项目和客户信息。',
  input: z.strictObject({
    record_id: Id.describe('有错的那一条：设计知识和结构方案填 record_id，专利填 doc_id'),
    description: ReportCreate.shape.description.describe('哪里不对，最多 1000 个字'),
  }),
  output: { report_id: z.number().int(), status: z.string() },
};

/** 登记给协议层用的说明和格式 */
export const toolSpec = (name: McpToolName) => {
  const { description, input, output } = name === 'report_error' ? REPORT : TOOLS[name];
  return { title: MCP_TOOLS[name], description, input: input as z.ZodObject, output: z.strictObject({ ...output, ...(name === 'report_error' ? {} : COMMON_OUTPUT) }) as z.ZodObject };
};

/** 新增一条报错。报错人取自令牌所属的账号 */
export async function reportError({ db, today }: ToolContext, tokenId: number, args: unknown): Promise<Record<string, unknown>> {
  const { record_id: targetId, description } = REPORT.input.parse(storable(args));
  const { by, via } = await mcpTokenOwner(db, tokenId);
  const report = await createReport(db, { targetId, description }, { by, on: today() }, via);
  if (!report) throw new UserError(`没有 ${targetId} 这条内容，没有提交。请填查询结果里的 record_id 或 doc_id`);
  return { report_id: report.id, status: '待处理' };
}

/** 检查参数、查询，并加上每次都要带的未覆盖范围和提示。参数不合规定时抛 ZodError */
export async function runTool({ db, collection, today }: ToolContext, name: McpQueryName, args: unknown): Promise<Record<string, unknown>> {
  const { input: schema, run } = TOOLS[name] as { input: z.ZodObject; run: (read: Read, input: unknown) => Promise<{ areas: { domain: string; slots: string[] }[]; result: object }> };
  const input = schema.parse(args) as { countries?: string[] };
  const on = today();
  return snapshot(db, async (tx) => {
    const vocabularies = await vocabulariesOf(tx);
    const disabled = await disabledIds(tx);
    const { areas, result } = await run({ tx, vocabularies, on, disabled, reports: await openReports(tx), pending: collection ? await openPending(tx, disabled) : [], collection }, input);
    const domains = [...new Set(areas.map((a) => a.domain))];
    let unplaced = 0;
    if (collection) for (const d of domains) unplaced += await countUnplaced(within(tx), d);
    return { ...result, ...(await coverageOf(tx, vocabularies, areas, input.countries ?? [], on)), families_without_slot: unplaced, families_not_checked_for_slot: await countUnchecked(tx, areas), notice: NOTICE };
  });
}
