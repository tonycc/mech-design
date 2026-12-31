// 待处理的内容：还没有发布的设计知识、没有标注部位的家族，和专利里没有处理完的地方。一并返回，但与已发布的分开，并写明为什么没有通过

import { cautionOf, type ConclusionDraft, currentWording, searchText, type StructureTerm } from '@mech-design/shared';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { reviewItems, unplacedFamilies, uploadedFiles } from '../db/collection-schema.ts';
import { wordVariants } from '../db/search.ts';
import { patentClaims, patentDocuments } from '../db/schema.ts';
import type { Tx } from '../db/snapshot.ts';
import { describeSources } from '../db/sources.ts';
import type { Vocabularies } from './facts.ts';

const STATUS = '待处理：没有通过检查，还没有发布';
/** 论文、标准和手册有版权，照抄原文的结论不能带出去；与检查时写的原因相同 */
const COPIED = '照抄了原文';

export const PendingFacts = z.strictObject({
  pending_id: z.number().int().describe('在“待处理”里的编号，不是记录编号，不能用来报错'),
  status: z.string().describe('回答时须写明'),
  reason: z.string().describe('为什么没有通过检查，回答时须一并写出'),
  domain: z.string(),
  kind: z.string(),
  statement: z.string().describe('程序提炼的草稿，可能有误，须与原文核对'),
  conditions: z.string().nullable(),
  credibility: z.string(),
  metric: z.string().nullable(),
  value: z.number().nullable(),
  unit: z.string().nullable().describe('可能不是通用写法'),
  required_measure: z.string().nullable(),
  component_slots: z.array(z.string()),
  sub_architectures: z.array(z.string()),
  sources: z.array(z.strictObject({ source: z.string(), label: z.string() })),
  quote: z.strictObject({ text: z.string().nullable().describe('逐字原文；null 表示出自论文、标准或手册，不返回原文'), where: z.string() }).nullable(),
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

export interface Pending { id: number; reason: string; draft: ConclusionDraft }
const relatedTo = ({ replaces, base }: ConclusionDraft) => [...new Set([...(replaces ? [replaces] : []), ...(base?.related ?? [])])];
/** 编号是另一个编号的开头时不算提到 */
const mentions = (text: string, id: string) => text.split(id).slice(1).some((rest) => !/^[A-Za-z0-9_-]/.test(rest));

/** 还没有处理的单条结论。与本地停用的知识有关的不返回：它和原因里都写着停用的内容 */
export async function openPending(tx: Tx, disabled: Set<string>): Promise<Pending[]> {
  const rows = await tx.select({ id: reviewItems.id, reason: reviewItems.reason, draft: reviewItems.draft }).from(reviewItems)
    .where(and(isNull(reviewItems.action), isNotNull(reviewItems.draft))).orderBy(asc(reviewItems.id));
  return rows.map((r) => ({ id: r.id, reason: r.reason!, draft: r.draft! }))
    .filter(({ reason, draft }) => !relatedTo(draft).some((id) => disabled.has(id)) && ![...disabled].some((id) => mentions(reason, id)));
}

export const slotsOf = ({ draft }: Pending) => draft.record.applies_to?.component_slots ?? [];
export const pendingArchitectures = ({ draft: { record } }: Pending) => [...new Set([...(record.sub_architecture ? [record.sub_architecture] : []), ...(record.applies_to?.architectures ?? [])])];
/** 出自这些专利，或与这些已发布的设计知识有关 */
export const isAbout = ({ draft }: Pending, docIds: Set<string>, recordIds: Set<string>) =>
  (draft.record.sources ?? []).some((s) => docIds.has(s.split('#')[0]!)) || relatedTo(draft).some((id) => recordIds.has(id));

/** 按文字查，与已发布的一样须全部命中，也按标准用语扩展；另查引文和各国原文 */
export function pendingMatcher(text: string, terms: StructureTerm[], vocabularies: Vocabularies): (p: Pending) => boolean {
  const words = wordVariants(text, terms);
  const symptoms = new Map(vocabularies.flatMap((v) => v.symptomTags).map((t) => [t.id, t.name]));
  return ({ draft: { record, quote, versions } }) => {
    const own = searchText([record.statement, record.conditions, record.metric, record.unit, record.literal_check, record.required_measure, ...(record.symptom_tags ?? []).map((t) => symptoms.get(t) ?? t), quote?.text, ...(versions?.others ?? []).flatMap((v) => v.quotes ?? [])]);
    return words.every((variants) => variants.some((v) => own.includes(v)));
  };
}

export async function pendingFacts(tx: Tx, rows: Pending[]): Promise<z.output<typeof PendingFacts>[]> {
  const idsOf = (p: Pending) => (p.draft.record.sources ?? []).map((s) => s.split('#')[0]!);
  const ids = [...new Set(rows.flatMap(idsOf))];
  if (!rows.length) return [];
  const patents = new Set(ids.length ? (await tx.select({ id: patentDocuments.docId }).from(patentDocuments).where(inArray(patentDocuments.docId, ids))).map((d) => d.id) : []);
  const titles = new Map(ids.length ? (await tx.select({ id: uploadedFiles.refId, title: uploadedFiles.title }).from(uploadedFiles).where(inArray(uploadedFiles.refId, ids))).map((f) => [f.id!, f.title]) : []);
  const described = await describeSources(tx, rows.map((p) => ({ sources: p.draft.record.sources ?? [], citedReferences: [], sourceQuotes: null })));
  return rows.map((p, i) => {
    const { id, reason, draft: { domain, record, quote, versions, ...draft } } = p;
    const own = idsOf(p);
    const fromPatent = own.length > 0 && own.every((x) => patents.has(x));
    return {
      pending_id: id, status: STATUS, reason: currentWording(reason), domain, kind: record.kind,
      statement: !fromPatent && reason.includes(COPIED) ? '没有返回：照抄了资料的原文，请看出处' : record.statement,
      conditions: !fromPatent && reason.includes(COPIED) ? null : record.conditions ?? null, credibility: record.credibility,
      metric: record.metric ?? null, value: record.value ?? null, unit: record.unit ?? null, required_measure: !fromPatent && reason.includes(COPIED) ? null : record.required_measure ?? null,
      component_slots: slotsOf(p), sub_architectures: pendingArchitectures(p),
      sources: described[i]!.links.map((link, n) => {
        const source = described[i]!.sources[n]!;
        const [ref = '', anchor = ''] = source.split('#');
        return { source, label: titles.has(ref) ? `${titles.get(ref)} ${anchor}` : link.label };
      }),
      quote: quote ? { text: fromPatent ? quote.text : null, where: quote.where } : null,
      other_countries: (versions?.others ?? []).map((v) => ({ source: v.source, country: v.country, result: v.result, quotes: v.quotes ?? [], difference: v.problem ? currentWording(v.problem) : null })),
      related_records: relatedTo({ domain, record, ...draft }), caution: cautionOf(record.kind),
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
