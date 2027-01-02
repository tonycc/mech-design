// 开放给第三方工具的 4 个只读查询，和一个只能新增报错的工具。每次查询在同一份快照里读完，灯号、比对结果与门户用同一套函数算出

import { createHash } from 'node:crypto';
import { CHOICE_NOTE, cautionOf, currentWording, explainLight, isChoice, Jurisdiction, KNOWLEDGE_KINDS, type McpQueryName, type McpToolName, MCP_TOOLS, ReportCreate, STATUS_LIGHTS, VERDICT_NAME } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Db, UserError } from '../db/client.ts';
import { disabledIds, inUse } from '../db/overrides.ts';
import { patentsIn } from '../db/patents.ts';
import { findFailures, getCatalog, getPatent } from '../db/portal.ts';
import { findOwners } from '../db/renamed.ts';
import { createReport, openReports } from '../db/reports.ts';
import { designKnowledge, patentDocuments, patentRights } from '../db/schema.ts';
import { searchLibrary } from '../db/search.ts';
import { snapshot, type Tx } from '../db/snapshot.ts';
import { describeSources } from '../db/sources.ts';
import { mcpTokenOwner, storable } from '../db/mcp-tokens.ts';
import { findStructuresIn } from '../db/structures.ts';
import { familySummaries, type FamilySummary } from '../db/summaries.ts';
import { readVocabulary, type Terms } from '../db/vocabulary.ts';
import { getWikiPage } from '../db/wiki.ts';
import { architecturesOf, citedDocs, COMMON_OUTPUT, groupRights, KnowledgeFacts, knowledgeFacts, legalStatus, NOTICE, type OpenReports, PatentFacts, patentFacts, patentPendingFacts, reportFacts, reportsOn, scopeOf } from './facts.ts';
import { isAbout, openPending, patentPending, type Pending, pendingArchitectures, PendingFacts, pendingFacts, pendingMatcher, pendingSources } from './pending.ts';

export interface ToolContext {
  db: Db;
  /** 没有采集功能时，没有待处理的内容 */
  collection: boolean;
  /** 报错记的日期，格式 YYYY-MM-DD */
  today: () => string;
}
interface Read { tx: Tx; vocabulary: Terms; /** 本地停用的知识编号 */ disabled: Set<string>; /** 还没有处理完的报错 */ reports: OpenReports; /** 等人处理、还没有发布的设计知识 */ pending: Pending[] }

const Id = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1).max(200);
const countries = z.array(Jurisdiction).max(50).transform((list) => [...new Set(list)]);
const Countries = countries.default([]).describe('生产国和销售国的两位代码，如 ["CN","US"]；欧洲写具体国家，不写 EP。不填就不按国家查');

/** 没有写在 schema 里的参数一律拒绝，如 brief_id */
const define = <I extends z.ZodObject, O extends z.ZodRawShape>(tool: {
  description: string;
  input: I;
  output: O;
  run: (read: Read, input: z.output<I>) => Promise<z.input<z.ZodObject<O>>>;
}) => tool;

const { searchText: _, ...knowledgeColumns } = getTableColumns(designKnowledge);
/** 在同一份快照里调用门户的查询 */
const within = (tx: Tx) => tx as unknown as Db;
const PUBLIC_KIND = z.enum(KNOWLEDGE_KINDS);

/** 一页清单最多这么多字，免得占满模型的上下文；一个家族就超过的单独成一页 */
const LIST_PAGE = 40_000;
function paged<T>(items: T[], limit: number): T[][] {
  const pages: T[][] = [];
  let size = 0;
  for (const item of items) {
    const own = JSON.stringify(item).length;
    if (!pages.length || size + own > limit) {
      pages.push([]);
      size = 0;
    }
    pages.at(-1)!.push(item);
    size += own;
  }
  return pages.length ? pages : [[]];
}
/** 没有摘要的用各件独立权利要求的原文代替，连原文也没有的用标题 */
function summaryFacts(title: string, { text, problem, claims }: FamilySummary): { summary: string; summary_note: string | null } {
  if (text) return { summary: text, summary_note: problem && `复核指出：${problem}` };
  return claims.length
    ? { summary: claims.map((c) => `${c.publication} 权利要求 ${c.claimNo}：${c.text}`).join('\n'), summary_note: '没有摘要，这里是各件独立权利要求的原文' }
    : { summary: title, summary_note: '没有摘要，未取到原文，这里是标题' };
}

const fetchFtoSet = define({
  description: '列出指定国家在库的全部发明和实用新型专利家族，每个家族一条摘要，不归类、不截断，不含已确认失效的。须逐页读完、看完全部摘要再挑选可能相关的，再用 get_source_evidence_detail 按 doc_id 分批读技术特征和原文。摘要只供挑选，不能据此判断侵权。查出 0 件不等于没有风险，须同时说明 scope。',
  input: z.strictObject({
    countries: countries.refine((c) => c.length > 0, '请至少填写一个国家').describe('生产国和销售国的两位代码，如 ["CN","US"]；欧洲写具体国家，不写 EP'),
    keywords: Text.optional().describe('多个词用空格分开。只把命中的家族标出并排在前面，不会去掉其他家族'),
    page: z.number().int().min(1).max(100_000).default(1).describe('第几页，从 1 起；pages_left 不为 0 时接着读下一页'),
  }),
  output: {
    instruction: z.string(),
    countries: z.array(z.string()),
    total: z.number().int().describe('专利件数，各页合计'),
    total_families: z.number().int().describe('家族数，各页合计'),
    page: z.number().int(), pages_left: z.number().int().describe('还有几页没读'),
    list_id: z.string().describe('清单的编号。各页不同说明其间清单有变，须从第 1 页重读'),
    families: z.array(z.strictObject({
      family_id: z.string(), title: z.string(), assignee: z.string(),
      summary: z.string(), summary_note: z.string().nullable().describe('不为 null 时，说明摘要有什么问题，或是用什么代替的'),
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
    message: z.string().optional(),
  },
  run: async ({ tx, reports }, input) => {
    const rows = await patentsIn(tx, input.countries);
    const screened = rows.filter((r) => r.patent.patentRightType !== 'design');
    const listed = screened.filter((r) => r.light !== 'WHITE');
    const matched = input.keywords ? new Set((await searchLibrary(within(tx), { text: input.keywords })).families.map((f) => f.familyId)) : undefined;
    const docs = new Set(listed.map((r) => r.patent.docId));
    const unfinished = await patentPending(tx, [...docs]);
    const familyIds = [...new Set(listed.map((r) => r.patent.familyId))];
    const summaries = await familySummaries(tx, familyIds);
    const families = familyIds.map((familyId) => {
      const own = listed.filter((r) => r.patent.familyId === familyId);
      const patents = [...new Map(own.map((r) => [r.patent.docId, r.patent])).values()];
      return {
        family_id: familyId, title: patents[0]!.title, assignee: patents[0]!.assigneeOrAuthor, ...summaryFacts(patents[0]!.title, summaries.get(familyId)!),
        ...(matched ? { matches_keywords: matched.has(familyId) } : {}),
        patents: patents.map((p) => ({
          doc_id: p.docId, publication: p.effectivePublication, right_type: p.patentRightType, split: p.parseState === 'elements_done', pending: unfinished.get(p.docId) ?? [], ...reportsOn(reports, p.docId),
          legal_status: groupRights(own.filter((r) => r.patent.docId === p.docId).map((r) => ({ country: r.right.country, light: r.light, reason: r.reason }))),
        })),
      };
    }).sort((a, b) => Number(b.matches_keywords ?? false) - Number(a.matches_keywords ?? false));
    const pages = paged(families, LIST_PAGE);
    if (input.page > pages.length) throw new UserError(`只有 ${pages.length} 页`);
    const left = pages.length - input.page;
    return {
      instruction: left ? `请看完全部摘要再挑选：还有 ${left} 页没读，请接着读第 ${input.page + 1} 页` : '请看完全部摘要再挑选',
      countries: input.countries, total: docs.size, total_families: families.length, page: input.page, pages_left: left,
      list_id: createHash('sha256').update(JSON.stringify(pages.map((p) => p.map((f) => f.family_id)))).digest('hex').slice(0, 12),
      families: pages[input.page - 1]!,
      // 在所查国家全部失效的才没有列出
      confirmed_expired: new Set(screened.filter((r) => r.light === 'WHITE' && !docs.has(r.patent.docId)).map((r) => r.patent.docId)).size,
      designs_not_screened: new Set(rows.filter((r) => r.patent.patentRightType === 'design').map((r) => r.patent.docId)).size,
      ...(docs.size ? {} : { message: '没有记录。不代表没有风险，请看 scope' }),
    };
  },
});

const PAGE_SIZE = 50;
const queryEvidences = define({
  description: '查设计知识：机理、设计基线、材料、公差、失效模式、规避参考、术语和结构方案。可以按文字、种类和数值范围查，条件之间是“并且”。没有通过检查、还没有发布的也返回，单独列在 pending_records。',
  input: z.strictObject({
    query: Text.optional().describe('中、日、韩、英文都可以，多个词用空格分开，须全部命中；查不到时减少词再试。也可以写故障现象'),
    kinds: z.array(PUBLIC_KIND).max(20).default([]).describe('不填就查全部种类'),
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
  run: async ({ tx, vocabulary, disabled, reports, pending }, input) => {
    let found = await tx.select(knowledgeColumns).from(designKnowledge).where(inUse).orderBy(designKnowledge.recordId);
    if (input.query) {
      const search = await searchLibrary(within(tx), { text: input.query });
      const failures = await findFailures(within(tx), { text: input.query });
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
    const unmarked = (k: (typeof found)[number]) => Number(!!input.sub_architecture && !architecturesOf(k).length);
    const matched = found.filter((k) => (!input.kinds.length || input.kinds.includes(k.kind))
      && fits(input.sub_architecture, architecturesOf(k))
      && inRange(k)).sort((a, b) => unmarked(a) - unmarked(b));
    const says = input.query ? pendingMatcher(input.query, vocabulary) : () => true;
    const known = new Set(matched.map((k) => k.recordId));
    // 单位写法认不出、数值没有读出的，不能判断在不在范围内，照样列出
    const mayBeInRange = ({ draft: { record } }: Pending) => input.metric_ranges.every((r) => record.metric === r.metric && (record.value === undefined || record.unit !== r.unit || (record.value >= (r.min ?? -Infinity) && record.value <= (r.max ?? Infinity))));
    // 要换掉已查到的那一条的，文字对不上也列出，免得只看到旧的
    const waiting = pending.filter((p) => isAbout(p, new Set(), known) || ((!input.kinds.length || (input.kinds as string[]).includes(p.draft.record.kind))
      && fits(input.sub_architecture, pendingArchitectures(p)) && mayBeInRange(p) && says(p)));
    const shown = matched.slice(input.offset, input.offset + PAGE_SIZE);
    const start = Math.max(0, input.offset - matched.length);
    const held = waiting.slice(start, start + PAGE_SIZE - shown.length);
    const next = input.offset + shown.length + held.length;
    return {
      total: matched.length, records: (await describeSources(tx, shown)).map((k) => knowledgeFacts(k, vocabulary, disabled, reports)),
      pending_total: waiting.length, pending_records: await pendingFacts(tx, held, vocabulary),
      next_offset: next < matched.length + waiting.length ? next : null, cited_patents: await patentFacts(tx, citedDocs([...shown, ...held.map((p) => ({ sources: pendingSources(p) }))]), reports),
      ...(matched.length ? {} : waiting.length ? { message: `没有已发布的记录，另有 ${waiting.length} 条待处理，见 pending_records` } : { message: '没有记录。没有符合全部条件的，可以减少条件再查；不要用自己的知识补成库里的结论' }),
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
    not_found: z.array(z.string()).describe('库里没有记录的编号'),
    message: z.string().optional(),
  },
  run: async ({ tx, vocabulary, disabled, reports, pending }, input) => {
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
    const absent = [...input.doc_ids.filter((id) => !owners.get(id)?.length), ...input.record_ids.filter((id) => !rows.some((k) => k.recordId === id))];
    const family = new Set(patents.flatMap((x) => [x.doc_id, ...x.family_members]));
    const asked = new Set(rows.map((k) => k.recordId));
    const held = pending.filter((p) => isAbout(p, family, asked));
    return {
      patents, records: (await describeSources(tx, rows)).map((k) => knowledgeFacts(k, vocabulary, disabled, reports)), pending_records: await pendingFacts(tx, held, vocabulary),
      cited_patents: await patentFacts(tx, citedDocs([...rows, ...held.map((p) => ({ sources: pendingSources(p) }))]).filter((id) => !facts.has(id)), reports),
      not_found: absent, ...(absent.length ? { message: `没有记录：${absent.join('、')}` } : {}),
    };
  },
});

const ENTRY = { catalog: '目录', structure: '结构方案', status: '各国法律状态', source: '专利家族' } as const;
const BODY_PART = 20_000;
const Page = z.strictObject({
  title: z.string(),
  body: z.string().nullable().describe('页面正文；null 时原因见 body_note'),
  body_note: z.string().nullable().describe('正文与现在的结论不一致的地方，以这里和 patents 为准'),
  next_offset: z.number().int().nullable().describe('不为 null 表示正文后面还有，没有读完'),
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
  not_related: z.array(z.strictObject({ doc_id: z.string(), publication: z.string(), title: z.string(), countries: z.array(z.string()) })).describe('与这种结构没有共同用语、没有比对的专利；用语可能没有对上，不能当作没有风险'),
  failure_modes: z.array(z.string()),
});
const navigate = define({
  description: '读目录和知识页面。不填参数时列出全部专利家族、结构方案、故障现象和各类设计知识的条数；entry_type 填 structure、status 或 source 读具体页面。结构方案页填了 countries 时，同时返回它对照所选国家专利的结果。挑选专利请用 fetch_jurisdiction_fto_set，目录里只有标题。',
  input: z.strictObject({
    entry_type: z.enum(['catalog', 'structure', 'status', 'source']).default('catalog').describe(Object.entries(ENTRY).map(([k, v]) => `${k} ${v}`).join('，')),
    slug: Id.optional().describe('structure 填结构方案的记录编号，source 填专利家族编号'),
    countries: Countries,
    offset: z.number().int().min(0).max(100_000_000).default(0).describe('接着读时填上次返回的 next_offset'),
  }),
  output: {
    catalog: z.strictObject({
      total_families: z.number().int(),
      families: z.array(z.strictObject({ family_id: z.string(), title: z.string(), assignee: z.string() })),
      next_offset: z.number().int().nullable().describe('不为 null 表示后面还有家族，没有读完'),
      structures: z.array(z.strictObject({ record_id: z.string(), name: z.string() })),
      symptoms: z.array(z.string()),
      knowledge: z.array(z.strictObject({ kind: z.string(), count: z.number().int() })),
    }).optional(),
    page: Page.optional(),
    structure: Structure.optional(),
    patents: z.array(PatentFacts).describe('这部分正文涉及的专利，灯号以这里为准'),
    records: z.array(z.strictObject({ record_id: z.string(), caution: z.string().nullable().describe('不为 null 时，引用这一条须原样写出'), ...reportFacts })).describe('涉及的设计知识'),
    pending_total: z.number().int().describe('同一范围里没有通过检查、还没有发布的设计知识条数，页面正文里没有它们；不为 0 时用 query_domain_evidences 读取 pending_records'),
    message: z.string().optional(),
  },
  run: async ({ tx, vocabulary, disabled, reports, pending }, { entry_type, slug, countries, offset }) => {
    if (entry_type === 'catalog') {
      if (slug !== undefined) throw new UserError('看目录不用填 slug；读具体页面请填写 entry_type');
      const { families, structures, symptoms, knowledge } = await getCatalog(within(tx));
      const end = offset + FAMILIES_PART;
      return {
        catalog: {
          total_families: families.length, families: families.slice(offset, end).map((f) => ({ family_id: f.familyId, title: f.title, assignee: f.assigneeOrAuthor })), next_offset: end < families.length ? end : null,
          structures: structures.map((s) => ({ record_id: s.recordId, name: s.statement })), symptoms: symptoms.map((s) => s.name), knowledge: knowledge.filter((k) => k.n).map((k) => ({ kind: k.kind, count: k.n })),
        },
        patents: [], records: [], pending_total: pending.length,
      };
    }
    if (entry_type === 'status' ? slug !== undefined : !slug) throw new UserError(entry_type === 'status' ? '各国法律状态不用填 slug' : `请在 slug 填写${entry_type === 'structure' ? '结构方案的记录' : '专利家族'}编号`);
    const members = entry_type === 'source' ? (await tx.select({ docId: patentDocuments.docId }).from(patentDocuments).where(eq(patentDocuments.familyId, slug!)).orderBy(patentDocuments.docId)).map((d) => d.docId) : [];
    if (entry_type === 'source' && !members.length) throw new UserError(`没有专利家族 ${slug!}`);
    const [own] = entry_type === 'structure' ? (await findStructuresIn(tx, { countries, recordId: slug! })).structures : [];
    if (entry_type === 'structure' && !own) throw new UserError(`没有结构方案 ${slug!}`);
    const page = await getWikiPage(within(tx), { kind: entry_type, ...(slug === undefined ? {} : { id: slug }) });
    const cited = page?.citations.map((c) => c.record) ?? [];
    const withheld = cited.some((id) => disabled.has(id));
    const body = withheld || !page ? '' : page.body.slice(offset, offset + BODY_PART);
    const next = page && !withheld && offset + BODY_PART < page.body.length ? offset + BODY_PART : null;
    const docs = (await tx.select({ id: patentDocuments.docId }).from(patentDocuments).where(inArray(patentDocuments.docId, cited))).map((d) => d.id);
    // 正文分几次读时，只给这部分写到的；整页不给的全部列出
    const patents = await patentFacts(tx, entry_type === 'source' ? members : withheld ? docs : docs.filter((id) => body.includes(`[${id}`)), reports);
    const notes = page ? await differences(tx, page, patents.map((p) => p.doc_id), reports) : [];
    const unrelated = new Map<string, z.input<typeof Structure>['not_related'][number]>();
    for (const r of own?.results.filter((x) => !x.related) ?? []) {
      const one = unrelated.get(r.docId) ?? { doc_id: r.docId, publication: r.effectivePublication, title: r.title, countries: [] };
      one.countries.push(r.country);
      unrelated.set(r.docId, one);
    }
    return {
      ...(page ? {
        page: {
          title: page.title,
          // 正文由记录编译，不知道客户停用了哪些；挑不干净，所以整页不给
          body: withheld ? null : body,
          body_note: [...(withheld ? ['正文引用了已不采用的内容，没有返回。请用 query_domain_evidences 和 fetch_jurisdiction_fto_set 分别查询'] : []), ...notes].join('\n') || null,
          next_offset: next,
          records: cited.filter((id) => !disabled.has(id)),
        },
      } : { message: '这一页还没有生成' }),
      ...(own && countries.length ? {
        structure: {
          record_id: own.structure.recordId, name: own.structure.statement, ...reportsOn(reports, own.structure.recordId),
          results: groupResults(own.results, vocabulary), not_related: [...unrelated.values()], failure_modes: own.related.filter((k) => k.kind === 'failure_mode').map((k) => k.recordId),
        },
      } : {}),
      patents,
      records: cited.length ? await recordFacts(tx, inArray(designKnowledge.recordId, cited), reports) : [],
      pending_total: pending.filter((p) => entry_type === 'status' || isAbout(p, new Set(members), new Set(entry_type === 'structure' ? [slug!] : []))).length,
    };
  },
});
/** 目录一次列多少个家族 */
const FAMILIES_PART = 300;

const recordFacts = async (tx: Tx, where: ReturnType<typeof eq>, reports: OpenReports) =>
  (await tx.select({ id: designKnowledge.recordId, kind: designKnowledge.kind }).from(designKnowledge).where(and(inUse, where)).orderBy(designKnowledge.recordId))
    .map((k) => ({ record_id: k.id, caution: cautionOf(k.kind), ...reportsOn(reports, k.id) }));

type Results = Awaited<ReturnType<typeof findStructuresIn>>['structures'][number]['results'];
/** 同一件专利在各国的比对结果相同，只按灯号分开 */
function groupResults(results: Results, { structureTerms }: Terms): z.input<typeof Structure>['results'] {
  const names = new Map(structureTerms.map((t) => [t.id, t.short_name ?? t.name]));
  const groups = new Map<string, z.input<typeof Structure>['results'][number]>();
  for (const r of results.filter((x) => x.related)) {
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

/** 检查参数、查询，并加上每次都要带的范围说明和提示。参数不合规定时抛 ZodError */
export async function runTool({ db, collection }: ToolContext, name: McpQueryName, args: unknown): Promise<Record<string, unknown>> {
  const { input: schema, run } = TOOLS[name] as { input: z.ZodObject; run: (read: Read, input: unknown) => Promise<object> };
  const input = schema.parse(args) as { countries?: string[] };
  return snapshot(db, async (tx) => {
    const disabled = await disabledIds(tx);
    const result = await run({ tx, vocabulary: await readVocabulary(tx), disabled, reports: await openReports(tx), pending: collection ? await openPending(tx, disabled) : [] }, input);
    return { ...result, scope: await scopeOf(tx, input.countries ?? []), notice: NOTICE };
  });
}
