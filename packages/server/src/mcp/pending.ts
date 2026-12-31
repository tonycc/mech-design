// 待处理的内容：还没有发布的设计知识、没有标注部位的家族，和专利里没有处理完的地方。一并返回，但与已发布的分开，并写明为什么没有通过

import { cautionOf, type ConclusionDraft, currentWording, searchText, type StructureTerm } from '@mech-design/shared';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { documentConclusions, extractedConclusions, knowledgeExtractions, reviewItems, unplacedFamilies, uploadedFiles } from '../db/collection-schema.ts';
import { wordVariants } from '../db/search.ts';
import { patentClaims, patentDocuments } from '../db/schema.ts';
import type { Tx } from '../db/snapshot.ts';
import { describeSources } from '../db/sources.ts';
import type { Vocabularies } from './facts.ts';

const STATUS = '待处理：没有通过检查，还没有发布';
/** 论文、标准和手册有版权，照抄原文的结论不能带出去；与检查时写的原因相同 */
const COPIED = '照抄了原文';
/** 引文没有对上原文的，草稿里这样写出处；这段文字可能是模型改写的，不能当作原文 */
const UNMATCHED = '没有核对上出处';
/** 与同一份文件或同一家族的另一条重复的，原因里写着那一条的正文，没有写编号 */
const REPEATED = /可能与另一条结论重复，出自同一处原文：([\s\S]*?)(?=。相关的旧结论：|$)/;

export const PendingFacts = z.strictObject({
  pending_id: z.number().int().describe('在“待处理”里的编号，不是记录编号，不能用来报错'),
  status: z.string().describe('回答时须写明'),
  reason: z.string().describe('为什么没有通过检查，回答时须一并写出'),
  domain: z.string(),
  family_id: z.string().nullable().describe('从哪个专利家族提炼；出自论文、标准或手册的为 null'),
  kind: z.string(),
  statement: z.string().describe('程序提炼的草稿，可能有误，须与原文核对'),
  conditions: z.string().nullable(),
  credibility: z.string(),
  metric: z.string().nullable(),
  value: z.number().nullable(),
  unit: z.string().nullable().describe('可能不是通用写法'),
  required_measure: z.string().nullable(),
  literal_check: z.string().nullable().describe('规避参考：各国权利要求字面上的比对结果，须一并写出'),
  symptoms: z.array(z.string()),
  component_slots: z.array(z.string()),
  sub_architectures: z.array(z.string()),
  sources: z.array(z.strictObject({ source: z.string(), label: z.string() })),
  quote: z.strictObject({ text: z.string().nullable().describe('逐字原文；null 表示不能返回：出自论文、标准或手册，或有的引文没有对上原文'), where: z.string() }).nullable().describe('null 表示没有对上原文的引文'),
  other_countries: z.array(z.strictObject({
    source: z.string(), country: z.string(), result: z.enum(['same', 'different', 'absent']).describe('same 一致，different 不一致，absent 没有写到'), quotes: z.array(z.string()), difference: z.string().nullable(),
  })).describe('同族其他国家的原文是怎么写的；不一致的须逐国写出，不能只取一国'),
  related_records: z.array(z.string()).describe('与哪些已发布的设计知识有关：可能重复，或会换掉它'),
  caution: z.string().nullable().describe('不为 null 时，回答里须原样写出'),
});
export const UnplacedFacts = z.strictObject({
  family_id: z.string(), title: z.string(), publications: z.array(z.string()), status: z.string(), reason: z.string(),
  claim: z.string().nullable().describe('一条权利要求的原文'),
});

export interface Pending {
  id: number; reason: string; draft: ConclusionDraft;
  /** 从哪个家族提炼，和依据的是哪一件的说明书。引文没有对上的草稿没有出处，只能这样找到专利 */
  family?: { id: string; docIds: string[]; readFrom: string | null };
  /** 对上了原文的引文；undefined 表示没有存下提炼结果，分不开 */
  matched?: { text: string; where: string }[];
  /** 可能与它重复的已发布的一条 */
  repeats?: string;
}
type Related = Pick<Pending, 'draft' | 'repeats'>;
const relatedTo = ({ draft: { replaces, base }, repeats }: Related) => [...new Set([...(replaces ? [replaces] : []), ...(base?.related ?? []), ...(repeats ? [repeats] : [])])];
/** 编号是另一个编号的开头时不算提到 */
const mentions = (text: string, id: string) => text.split(id).slice(1).some((rest) => !/^[A-Za-z0-9_-]/.test(rest));

/** 还没有处理的单条结论。与本地停用的知识有关的不返回：它和原因里都写着停用的内容 */
export async function openPending(tx: Tx, disabled: Set<string>): Promise<Pending[]> {
  const open = and(isNull(reviewItems.action), isNotNull(reviewItems.draft));
  const rows = await tx.select({ id: reviewItems.id, reason: reviewItems.reason, draft: reviewItems.draft }).from(reviewItems).where(open).orderBy(asc(reviewItems.id));
  if (!rows.length) return [];
  const extracted = new Map((await tx.select({ item: reviewItems.id, group: extractedConclusions.familyId, quotes: extractedConclusions.quotes, readFrom: knowledgeExtractions.docId }).from(reviewItems)
    .innerJoin(extractedConclusions, eq(extractedConclusions.reviewItemId, reviewItems.id)).innerJoin(knowledgeExtractions, eq(knowledgeExtractions.familyId, extractedConclusions.familyId)).where(open)).map((r) => [r.item, r]));
  const uploaded = new Map((await tx.select({ item: reviewItems.id, group: documentConclusions.uploadId, quotes: documentConclusions.quotes }).from(reviewItems)
    .innerJoin(documentConclusions, eq(documentConclusions.reviewItemId, reviewItems.id)).where(open)).map((r) => [r.item, r]));
  const families = [...new Set([...extracted.values()].map((r) => r.group))];
  const documents = families.length ? await tx.select({ id: patentDocuments.docId, familyId: patentDocuments.familyId }).from(patentDocuments).where(inArray(patentDocuments.familyId, families)) : [];
  const pending: Pending[] = [];
  for (const row of rows) {
    const [draft, own, file] = [row.draft!, extracted.get(row.id), uploaded.get(row.id)];
    let reason = row.reason!;
    let repeats: string | undefined;
    const twin = REPEATED.exec(reason);
    if (twin) {
      const same = (table: typeof extractedConclusions | typeof documentConclusions) => and(isNotNull(table.recordId), sql`${table.record} ->> 'statement' = ${twin[1]!}`);
      const [found] = own ? await tx.select({ id: extractedConclusions.recordId }).from(extractedConclusions).where(and(eq(extractedConclusions.familyId, own.group), same(extractedConclusions)))
        : file ? await tx.select({ id: documentConclusions.recordId }).from(documentConclusions).where(and(eq(documentConclusions.uploadId, file.group), same(documentConclusions))) : [];
      repeats = found?.id ?? undefined;
      // 正文不返回：那一条可能已经停用，也可能照抄了资料
      reason = reason.replace(REPEATED, () => `可能与${repeats ? ` ${repeats} ` : '另一条结论'}重复，出自同一处原文`);
    }
    const quotes = (own ?? file)?.quotes;
    pending.push({
      id: row.id, reason, draft, ...(repeats ? { repeats } : {}),
      ...(own ? { family: { id: own.group, docIds: documents.filter((d) => d.familyId === own.group).map((d) => d.id), readFrom: own.readFrom } } : {}),
      ...(quotes ? { matched: quotes.filter((q) => q.where !== UNMATCHED).map((q) => ({ text: q.text, where: q.where === 'description' ? '说明书' : q.where })) } : {}),
    });
  }
  return pending.filter((p) => !relatedTo(p).some((id) => disabled.has(id)) && ![...disabled].some((id) => mentions(p.reason, id)));
}

export const slotsOf = ({ draft }: Pending) => draft.record.applies_to?.component_slots ?? [];
export const pendingArchitectures = ({ draft: { record } }: Pending) => [...new Set([...(record.sub_architecture ? [record.sub_architecture] : []), ...(record.applies_to?.architectures ?? [])])];
/** 出自这些专利，或与这些已发布的设计知识有关 */
export const isAbout = (p: Pending, docIds: Set<string>, recordIds: Set<string>) =>
  pendingSources(p).some((s) => docIds.has(s.split('#')[0]!)) || Boolean(p.family?.docIds.some((id) => docIds.has(id))) || relatedTo(p).some((id) => recordIds.has(id));
/** 引了哪些专利；没有出处的，是提炼时读的那一件 */
export const pendingSources = ({ draft: { record }, family }: Pending) => (record.sources?.length ? record.sources : family?.readFrom ? [family.readFrom] : []);

/** 出自论文、标准和手册的，原因里可能带着资料原文和别的结论的正文，只写属于哪一类 */
const REASONS: [RegExp, string][] = [
  [/照抄了原文/, '照抄了原文'], [/引文(?:不在|在|从|没有写明|太短)|没有来源/, '引文没有核对上'], [/单位|数值|不在引文里/, '数值或单位没有核对上'], [/可能与.*(?:重复|同一件事)/s, '可能与别的结论重复'],
];
function documentReason(p: Pending): string {
  const [own = ''] = p.reason.split('。相关的旧结论：');
  const found = REASONS.filter(([is]) => is.test(own)).map(([, name]) => name);
  const related = relatedTo(p);
  return `${found.length ? found.join('；') : '没有通过复核'}${related.length ? `；与 ${related.join('、')} 有关` : ''}。具体原因见平台的“待处理”`;
}

/** 按文字查，与已发布的一样须全部命中，也按标准用语扩展；另查引文和各国原文 */
export function pendingMatcher(text: string, terms: StructureTerm[], vocabularies: Vocabularies): (p: Pending) => boolean {
  const words = wordVariants(text, terms);
  const symptoms = new Map(vocabularies.flatMap((v) => v.symptomTags).map((t) => [t.id, t.name]));
  return ({ draft: { record, quote, versions } }) => {
    const own = searchText([record.statement, record.conditions, record.metric, record.unit, record.literal_check, record.required_measure, ...(record.symptom_tags ?? []).map((t) => symptoms.get(t) ?? t), quote?.text, ...(versions?.others ?? []).flatMap((v) => v.quotes ?? [])]);
    return words.every((variants) => variants.some((v) => own.includes(v)));
  };
}

export async function pendingFacts(tx: Tx, rows: Pending[], vocabularies: Vocabularies): Promise<z.output<typeof PendingFacts>[]> {
  const idsOf = (p: Pending) => (p.draft.record.sources ?? []).map((s) => s.split('#')[0]!);
  const ids = [...new Set(rows.flatMap(idsOf))];
  if (!rows.length) return [];
  const patents = new Set(ids.length ? (await tx.select({ id: patentDocuments.docId }).from(patentDocuments).where(inArray(patentDocuments.docId, ids))).map((d) => d.id) : []);
  const titles = new Map(ids.length ? (await tx.select({ id: uploadedFiles.refId, title: uploadedFiles.title }).from(uploadedFiles).where(inArray(uploadedFiles.refId, ids))).map((f) => [f.id!, f.title]) : []);
  const described = await describeSources(tx, rows.map((p) => ({ sources: p.draft.record.sources ?? [], citedReferences: [], sourceQuotes: null })));
  const symptoms = new Map(vocabularies.flatMap((v) => v.symptomTags).map((t) => [t.id, t.name]));
  return rows.map((p, i) => {
    const { id, reason, family, matched, draft: { domain, record, quote, versions } } = p;
    const own = idsOf(p);
    const fromPatent = Boolean(family) || (own.length > 0 && own.every((x) => patents.has(x)));
    const doubtful = Boolean(quote?.where.includes(UNMATCHED));
    // 有引文没有对上的，没有与那一页比过是不是照抄
    const withheld = !fromPatent && (reason.includes(COPIED) || !own.length || doubtful);
    const quoted = quote && (!doubtful ? quote : !matched ? { text: null, where: quote.where } : matched.length ? { text: matched.map((q) => q.text).join('\n……\n'), where: [...new Set(matched.map((q) => q.where))].join('、') } : null);
    return {
      pending_id: id, status: STATUS, reason: fromPatent ? currentWording(reason) : documentReason(p), domain, family_id: family?.id ?? null, kind: record.kind,
      statement: withheld ? '没有返回：可能照抄了资料的原文，请看出处' : record.statement,
      conditions: withheld ? null : record.conditions ?? null, credibility: record.credibility,
      metric: withheld ? null : record.metric ?? null, value: record.value ?? null, unit: record.unit ?? null, required_measure: withheld ? null : record.required_measure ?? null,
      literal_check: withheld ? null : record.literal_check ?? null, symptoms: (record.symptom_tags ?? []).map((t) => symptoms.get(t) ?? t),
      component_slots: slotsOf(p), sub_architectures: pendingArchitectures(p),
      sources: described[i]!.links.map((link, n) => {
        const source = described[i]!.sources[n]!;
        const [ref = '', anchor = ''] = source.split('#');
        return { source, label: titles.has(ref) ? `${titles.get(ref)} ${anchor}` : link.label };
      }),
      quote: quoted ? { text: fromPatent ? quoted.text : null, where: quoted.where } : null,
      other_countries: (versions?.others ?? []).map((v) => ({ source: v.source, country: v.country, result: v.result, quotes: v.quotes ?? [], difference: v.problem ? currentWording(v.problem) : null })),
      related_records: relatedTo(p), caution: cautionOf(record.kind),
    };
  });
}

/** 一处部位也没有标出的家族，还没有写入知识库 */
export async function unplacedFacts(tx: Tx, domain?: string): Promise<z.output<typeof UnplacedFacts>[]> {
  const rows = await tx.select().from(unplacedFamilies).where(domain ? eq(unplacedFamilies.domainId, domain) : undefined).orderBy(asc(unplacedFamilies.familyId));
  return rows.map((f) => ({ family_id: f.familyId, title: f.title, publications: [...new Set([f.request, ...f.publications])], status: '待处理：没有标注部位，还没有写入知识库', reason: currentWording(f.reason), claim: f.claim?.text ?? null }));
}

/** 各件专利还有哪些地方没有处理完 */
export async function patentPending(tx: Tx, docIds: string[]): Promise<Map<string, string[]>> {
  if (!docIds.length) return new Map();
  const documents = await tx.select({ id: patentDocuments.docId, state: patentDocuments.parseState, type: patentDocuments.patentRightType, problem: patentDocuments.splitProblem, awaiting: patentDocuments.awaiting, publication: patentDocuments.effectivePublication }).from(patentDocuments).where(inArray(patentDocuments.docId, docIds));
  const claims = await tx.select({ id: patentClaims.docId, no: patentClaims.claimNo }).from(patentClaims).where(and(inArray(patentClaims.docId, docIds), eq(patentClaims.kind, 'to_confirm'))).orderBy(asc(patentClaims.claimNo));
  return new Map(documents.map((d) => {
    const own = claims.filter((c) => c.id === d.id).map((c) => c.no);
    return [d.id, [
      ...(d.state === 'not_fetched' ? ['未取到原文'] : d.state === 'failed' ? ['解析失败，权利要求可能不完整'] : []),
      ...(d.state === 'not_split' && d.type !== 'design' ? [`没有拆解成技术特征${d.problem ? `：${currentWording(d.problem)}` : ''}`] : []),
      ...(d.awaiting && d.awaiting !== d.publication ? [`有更新的文本 ${d.awaiting}，还没有取到`] : []),
      ...(own.length && d.state !== 'failed' ? [`权利要求 ${own.join('、')} 的类型待确认，没有拆解和比对`] : []),
    ]];
  }));
}
