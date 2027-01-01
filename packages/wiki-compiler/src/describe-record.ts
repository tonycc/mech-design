// 把记录的改动写成人能看懂的“哪一项、改前、改后”

import { CLAIM_KIND, countryName, type CoverageRecord, currentWording, type Difference, type DomainVocabulary, type FamilyRecord, KNOWLEDGE_KIND, type KnowledgeRecord, OTHER_STATES, type PatentRecord, type PatentText, recordHash, type ReferenceRecord, RIGHT_TYPE, type RightRecord, sourceReason, type StructureTerm } from '@mech-design/shared';
import type { Library } from './library.ts';
import type { StoredRecord } from './records.ts';

export interface Names { domain: (id: string) => string; slot: (domain: string, id: string) => string; term: (id: string) => string; symptom: (id: string) => string }
export function namesOf({ vocabularies }: Pick<Library, 'vocabularies'>): Names {
  const all = [...vocabularies.values()];
  return {
    domain: (id) => vocabularies.get(id)?.name ?? id,
    slot: (domain, id) => vocabularies.get(domain)?.componentSlots.find((s) => s.id === id)?.name ?? id,
    term: (id) => all.flatMap((v) => v.terms).find((t) => t.id === id)?.name ?? id,
    symptom: (id) => all.flatMap((v) => v.symptoms).find((s) => s.id === id)?.name ?? id,
  };
}

export function titleOf({ kind, id, domainId, content }: StoredRecord, names: Names): string {
  switch (kind) {
    case 'domain': return (content as Partial<DomainVocabulary>).name ?? '通用用语';
    case 'patent': return `${countryName((content as PatentRecord).country)} ${(content as PatentRecord).effective_publication}`;
    case 'text': return (content as PatentText).publication;
    case 'knowledge': return (content as KnowledgeRecord).statement;
    case 'family': case 'reference': return (content as FamilyRecord | ReferenceRecord).title;
    case 'coverage': {
      const { component_slot: slot, country } = content as CoverageRecord;
      return `${names.domain(domainId)} ${names.slot(domainId, slot)} ${countryName(country)}`;
    }
    default: return id;
  }
}

const LABEL: Record<string, string> = {
  // 专利家族
  title: '名称', assignee_or_author: '申请人', priority_ref: '优先权', members: '成员', members_checked_on: '成员核对日期', applicable_architectures: '适用构型', design_layer: '设计层', symptom_tags: '故障现象',
  // 专利
  family_id: '家族', country: '国家', patent_right_type: '专利类型', publications: '公开文本', effective_publication: '采用的文本', text_language: '原文语种', parse_state: '处理状态', split_problem: '没有拆成的原因',
  elements_outdated: '等待重新拆解', reviewed_by: '核对人', reviewed_on: '核对日期', same_model_review: '同模型复核', slots_pending: '部位待补标', grant_state: '授权情况', relations: '母案与分案', source_url: '来源', raw_file: '原件',
  total_claims_count: '权利要求总数', independent_claim_numbers: '独立权利要求', cross_reference_claim_numbers: '引用其他主题的权利要求', to_confirm_claim_numbers: '类型待确认的权利要求', dependent_claims_warning: '从属权利要求提示', scope_vs_us: '与美国版相比',
  evidence_anchors: '附图与段落',
  // 设计知识和出处
  kind: '类型', statement: '结论', literal_check: '字面比对', sub_architecture: '构型', applies_to: '适用范围', metric: '指标', value: '数值', unit: '单位', severity: '严重度', required_measure: '对应措施', equivalence_risk: '等同风险',
  related_records: '相关知识', sources: '来源', source_quotes: '引文', conditions: '适用条件', credibility: '可信程度', author_or_publisher: '作者或出版方', edition: '版次或年份', url: '链接',
  // 采集记录
  component_slot: '部位', query: '检索式', data_source: '数据源', searched_on: '检索日期', official_check_result: '与官方库核对', official_check_note: '差异', checked_by: '核对人', valid_until: '有效期至',
  // 品类
  name: '名称', component_slots: '部位', sub_architectures: '构型',
};
/** 只供程序核对用，不逐项列出 */
const INTERNAL = new Set(['doc_id', 'record_id', 'ref_id', 'reviewed_hash', 'slots_checked', 'slots_checked_claims', 'source_basis', 'hash']);
const VALUE: Record<string, Record<string, string>> = {
  patent_right_type: RIGHT_TYPE,
  parse_state: { elements_done: '已拆解', not_split: '未拆解', not_fetched: '未取到原文', failed: '解析失败' },
  grant_state: { granted: '已授权', published_only: '只有公开文本', unknown: '不明' },
};
const PRESENCE: Record<string, string> = { yes: '有', no: '没有', unclear: '须由代理人判断' };

const write = (value: unknown): string => {
  if (value === true) return '是';
  if (value === false) return '否';
  if (Array.isArray(value)) return value.map(write).join('、');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${LABEL[k] ?? k}：${write(v)}`).join('；');
  return String(value);
};

function rightText(r: RightRecord): string {
  const checked = r.official_register_verified ? `官方查册${r.status_light === 'WHITE' ? '失效' : '有效'}，${[r.register_name, r.query_ref, r.checked_by, r.checked_on].filter(Boolean).join(' ')}` : '';
  return [sourceReason(r.public_source_status), checked, r.est_expiry ? `预计 ${r.est_expiry} 到期` : '', r.note ?? ''].filter(Boolean).join('；');
}
const termText = (t: StructureTerm) => [t.name, t.kind, t.candidate ? '模型取名' : '', t.same_as ? `归并到 ${t.same_as}` : '', t.apart?.length ? `已拆开 ${t.apart.join('、')}` : '', t.short_name ? `简称 ${t.short_name}` : '', t.synonyms.length ? `同义 ${t.synonyms.join('、')}` : '', t.includes.length ? `包含 ${t.includes.join('、')}` : ''].filter(Boolean).join('；');

/** 一条记录的各项内容，写成文字；internal 是不列出的几项的校验值 */
function flatten({ kind, content, domainId }: StoredRecord, names: Names): { items: Map<string, string>; internal: string } {
  const items = new Map<string, string>();
  const internal: unknown[] = [];
  const put = (label: string, text: string) => { if (text) items.set(label, text); };
  if (kind === 'text') {
    const text = content as PatentText;
    put('公开号', text.publication);
    for (const c of text.claims) put(`原文 权利要求 ${c.claim_no}`, `${CLAIM_KIND[c.kind]}：${c.text}`);
    // 说明书很长，只写字数；字数相同而内容变了的也要看得出来
    if (text.description) put('说明书', `${text.description.length} 字${text.description_incomplete ? '（不全）' : ''}，校验值 ${recordHash([text.description])}`);
    return { items, internal: '' };
  }
  for (const [key, value] of Object.entries(content)) {
    if (value === null || value === undefined) continue;
    if (INTERNAL.has(key)) internal.push([key, value]);
    else if (key === 'rights') for (const r of value as RightRecord[]) for (const c of r.countries) put(`法律状态 ${c === OTHER_STATES ? '其余生效国' : countryName(c)}`, rightText(r));
    else if (key === 'independent_claims') {
      for (const claim of value as PatentRecord['independent_claims']) {
        for (const e of claim.elements) {
          put(`权利要求 ${claim.claim_no} 技术特征 ${e.id}`, [
            e.feature, `原文：${e.source_clause_quote}`, `用语：${e.structure_terms.map(names.term).join('、')}`, e.genus_term ? `上位概念：${e.genus_term}` : '', e.covered_mechanical_species?.length ? `包含：${e.covered_mechanical_species.join('、')}` : '',
            e.is_prior_art_baseline ? '属于现有技术' : '', ...(e.term_doubts ?? []).map((d) => `疑问：${names.term(d.term)}，${d.problem}`),
          ].filter(Boolean).join('\n'));
        }
        if (claim.scope_difference_note) put(`权利要求 ${claim.claim_no} 范围差异`, claim.scope_difference_note);
      }
    } else if (key === 'confirmed_claim_kinds') for (const c of value as NonNullable<PatentRecord['confirmed_claim_kinds']>) put(`权利要求 ${c.claim_no} 类型`, `${CLAIM_KIND[c.kind]}，${c.confirmed_by} ${c.confirmed_on} 确认`);
    else if (key === 'domain_slots') for (const [domain, slots] of Object.entries(value as Record<string, string[]>)) put(`部位 ${names.domain(domain)}`, slots.map((s) => names.slot(domain, s)).join('、'));
    else if (key === 'applies_to') {
      const { component_slots, architectures } = value as NonNullable<KnowledgeRecord['applies_to']>;
      put('适用部位', component_slots.map((s) => names.slot(domainId, s)).join('、'));
      put('适用构型', architectures.join('、'));
    } else if (key === 'structure_terms' && kind === 'domain') for (const t of value as StructureTerm[]) put(`用语 ${t.id}`, termText(t));
    else if (key === 'structure_terms') for (const [term, presence] of Object.entries(value as Record<string, string>)) put(`用语 ${names.term(term)}`, PRESENCE[presence] ?? presence);
    else if (key === 'symptom_tags') put(LABEL[key]!, (value as (string | { name: string })[]).map((s) => (typeof s === 'string' ? names.symptom(s) : s.name)).join('、'));
    else if (key === 'component_slots' || key === 'sub_architectures') put(LABEL[key]!, (value as { id: string; name?: string }[]).map((s) => `${s.name ?? s.id}（${s.id}）`).join('、'));
    else if (key === 'literal_check' || key === 'split_problem') put(LABEL[key]!, currentWording(value as string));
    else if (key === 'component_slot') put(LABEL[key]!, names.slot(domainId, value as string));
    else if (key === 'country') put(LABEL[key]!, countryName(value as string));
    else if (key === 'source_quotes') for (const q of value as NonNullable<KnowledgeRecord['source_quotes']>) { const at = `引文 ${q.source}`; put(at, [items.get(at), q.text].filter(Boolean).join('\n')); }
    else if (key === 'kind' && kind === 'knowledge') put(LABEL[key]!, KNOWLEDGE_KIND[value as string] ?? '结构方案');
    else put(LABEL[key] ?? key, VALUE[key]?.[value as string] ?? write(value));
  }
  return { items, internal: JSON.stringify(internal) };
}

/** 两版之间有哪些不同。整条新增或删除的只写一行 */
export function describeChange(before: StoredRecord | null | undefined, after: StoredRecord | null | undefined, names: Names): Difference[] {
  if (!before || !after) return [{ label: '内容', before: before ? titleOf(before, names) : null, after: after ? titleOf(after, names) : null }];
  const [a, b] = [flatten(before, names), flatten(after, names)];
  const found: Difference[] = [];
  if (before.domainId !== after.domainId) found.push({ label: '品类', before: names.domain(before.domainId), after: names.domain(after.domainId) });
  for (const label of new Set([...a.items.keys(), ...b.items.keys()])) {
    const [x, y] = [a.items.get(label) ?? null, b.items.get(label) ?? null];
    if (x !== y) found.push({ label, before: x, after: y });
  }
  if (!found.length && a.internal !== b.internal) found.push({ label: '程序核对用的标记', before: '以前的', after: '已更新' });
  // 如只是先后不同
  if (!found.length && JSON.stringify(before.content) !== JSON.stringify(after.content)) found.push({ label: '排列先后', before: '以前的', after: '已更新' });
  return found;
}
/** 列表里只写改了哪几项 */
export const changedLabels = (differences: Difference[]): string => {
  const labels = [...new Set(differences.map((d) => d.label))];
  return labels.length > 3 ? `${labels.slice(0, 3).join('、')}等 ${labels.length} 项` : labels.join('、');
};
