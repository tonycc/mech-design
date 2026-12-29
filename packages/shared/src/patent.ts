import { z } from 'zod';
import { Jurisdiction, PatentOffice } from './countries.ts';

export const PATENT_RIGHT_TYPES = ['invention', 'utility_model', 'design'] as const;
/** 查册作废后附在备注末尾，这一国列入待查册，重新查册后去掉 */
export const RECHECK = '授权以前的查册不再有效，须重新查册';
export const GRANT_STATES = ['granted', 'published_only', 'unknown'] as const;
/** not_fetched 是没取到原文：只有记录，没有全文文件 */
export const PARSE_STATES = ['elements_done', 'not_split', 'not_fetched', 'failed'] as const;
export const SOURCE_STATUSES = ['GRANTED_ACTIVE', 'PENDING', 'INACTIVE_REPORTED', 'UNKNOWN', 'PARSE_FAILED'] as const;
export const STATUS_LIGHTS = ['RED', 'YELLOW', 'WHITE'] as const;
export const CLAIM_KINDS = ['independent', 'dependent', 'cross_reference', 'to_confirm', 'deleted'] as const;
/** 程序判断不了时，由人确认成其中一种 */
export const CONFIRMED_KINDS = ['independent', 'dependent', 'cross_reference', 'deleted'] as const;
export type ConfirmedKind = (typeof CONFIRMED_KINDS)[number];

export const isoDate = z.iso.date();
export const nonEmpty = z.string().trim().min(1);
const claimNo = z.int().positive();

/** EP 专利里没有单独列出状态的其余生效国，入库时逐国展开 */
export const OTHER_STATES = 'OTHERS';

export const EPC_STATES = [
  'AL', 'AT', 'BE', 'BG', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HR', 'HU', 'IE', 'IS', 'IT',
  'LI', 'LT', 'LU', 'LV', 'MC', 'ME', 'MK', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'RS', 'SE', 'SI', 'SK', 'SM', 'TR',
] as const;

export const FamilyRecord = z.strictObject({
  family_id: nonEmpty,
  title: nonEmpty,
  assignee_or_author: nonEmpty,
  priority_ref: nonEmpty.optional(),
  members: z.array(nonEmpty).min(1),
  members_checked_on: isoDate,
  applicable_architectures: z.array(nonEmpty).default([]),
  design_layer: nonEmpty.optional(),
  symptom_tags: z.array(nonEmpty).default([]),
});
export type FamilyRecord = z.infer<typeof FamilyRecord>;

export const RightRecord = z
  .strictObject({
    countries: z.array(z.literal(OTHER_STATES).or(PatentOffice)).min(1),
    public_source_status: z.enum(SOURCE_STATUSES),
    official_register_verified: z.boolean(),
    status_light: z.enum(STATUS_LIGHTS),
    est_expiry: isoDate.nullish(),
    note: z.string().optional(),
    checked_by: nonEmpty.optional(),
    checked_on: isoDate.optional(),
    /** 查的是哪个官方登记簿，和在其中的查询编号 */
    register_name: nonEmpty.optional(),
    query_ref: nonEmpty.optional(),
  })
  .superRefine((r, ctx) => {
    if ((r.register_name || r.query_ref) && !r.official_register_verified) {
      ctx.addIssue({ code: 'custom', message: '没有查册的不写登记簿和查询编号' });
    }
    if (r.countries.includes(OTHER_STATES) && r.status_light !== 'YELLOW') {
      ctx.addIssue({ code: 'custom', message: `${OTHER_STATES} 只能是黄灯，红灯和白灯须逐国写明` });
    }
    if (r.status_light === 'WHITE') {
      if (!r.official_register_verified || !r.checked_by || !r.checked_on) {
        ctx.addIssue({ code: 'custom', message: '白灯必须有官方登记簿查册人和查册日期' });
      }
      return;
    }
    // 查得有效的以登记簿为准，不看公开源怎么说；没有授权的仍是黄灯，见 check.ts
    if (r.official_register_verified && r.checked_by && r.checked_on && r.status_light === 'RED') return;
    const expected = r.public_source_status === 'GRANTED_ACTIVE' ? 'RED' : 'YELLOW';
    if (r.status_light !== expected) {
      ctx.addIssue({ code: 'custom', message: `状态 ${r.public_source_status} 应为 ${expected}，现为 ${r.status_light}` });
    }
  });
export type RightRecord = z.infer<typeof RightRecord>;

export const ClaimElement = z.strictObject({
  id: nonEmpty,
  source_clause_quote: nonEmpty,
  feature: nonEmpty,
  structure_terms: z.array(nonEmpty).min(1),
  /** 复核认为候选用语不够准确的地方，处理该用语时参考，处理后删去 */
  term_doubts: z.array(z.strictObject({ term: nonEmpty, problem: nonEmpty })).min(1).optional(),
  genus_term: nonEmpty.optional(),
  covered_mechanical_species: z.array(nonEmpty).optional(),
  is_prior_art_baseline: z.boolean().optional(),
}).superRefine((e, ctx) => {
  for (const { term } of e.term_doubts ?? []) if (!e.structure_terms.includes(term)) ctx.addIssue({ code: 'custom', path: ['term_doubts'], message: `技术特征 ${e.id} 没有用到有疑问的用语 ${term}` });
});
export type ClaimElement = z.infer<typeof ClaimElement>;

export const PatentRecord = z.strictObject({
  doc_id: nonEmpty,
  family_id: nonEmpty,
  country: PatentOffice,
  patent_right_type: z.enum(PATENT_RIGHT_TYPES),
  publications: z.array(nonEmpty).min(1),
  effective_publication: nonEmpty,
  text_language: nonEmpty,
  parse_state: z.enum(PARSE_STATES),
  /** 自动拆解没有通过的原因。换了文本或重新拆解后才去掉，其间不再自动拆 */
  split_problem: nonEmpty.optional(),
  /** 已退回，或独立权利要求有变，等着重新拆解；其间 independent_claims 保留上一次的结果，只供对照，不参与比对 */
  elements_outdated: z.literal(true).optional(),
  /** 以前标的核对人，现在不再新增。reviewed_hash 是所核对内容的校验值，三项齐全且与现在的内容相符才算；重拆、换文本或改类型时由程序去掉 */
  reviewed_by: nonEmpty.optional(),
  reviewed_on: isoDate.optional(),
  reviewed_hash: z.string().regex(/^[0-9a-f]{12}$/).optional(),
  /** 拆解与复核用的是同一个模型 */
  same_model_review: z.literal(true).optional(),
  /** 标注部位没有完成，须再标一次；确实标不出的不写 */
  slots_pending: z.literal(true).optional(),
  grant_state: z.enum(GRANT_STATES),
  relations: z.union([
    z.literal('UNKNOWN'),
    z.array(
      z.strictObject({
        parent: nonEmpty,
        type: nonEmpty,
        /** 母案不能作为家族成员入库时注明原因：未公开、美国临时申请、国际申请 */
        outside_family: z.enum(['unpublished', 'provisional', 'pct']).optional(),
      }),
    ),
  ]),
  domain_slots: z.record(nonEmpty, z.array(nonEmpty)),
  /** 已由程序按哪些部位判断过，没有涉及的也在内 */
  slots_checked: z.record(nonEmpty, z.array(nonEmpty)).optional(),
  /** 判断时依据的各条权利要求的校验值；现在要看的有不在其中的，就算没有判断过 */
  slots_checked_claims: z.array(z.string().regex(/^[0-9a-f]{12}$/)).min(1).optional(),
  source_url: z.url(),
  /** 相对于所在品类；以 common/ 或 domains/ 开头的相对于仓库。没取到原文的不写 */
  raw_file: nonEmpty.optional(),
  evidence_anchors: z
    .strictObject({
      key_figures: z.array(nonEmpty).default([]),
      cropped_views: z.array(nonEmpty).default([]),
      key_paragraphs: z.array(nonEmpty).default([]),
    })
    .optional(),
  rights: z.array(RightRecord).min(1),
  total_claims_count: z.int().nonnegative(),
  independent_claim_numbers: z.array(claimNo),
  cross_reference_claim_numbers: z.array(claimNo),
  to_confirm_claim_numbers: z.array(claimNo),
  /** 程序判断不了、由人确认的类型，优先于全文文件里的；hash 是当时全部权利要求原文的校验值，原文变了就失效 */
  confirmed_claim_kinds: z
    .array(z.strictObject({ claim_no: claimNo, kind: z.enum(CONFIRMED_KINDS), hash: z.string().regex(/^[0-9a-f]{12}$/), confirmed_by: nonEmpty, confirmed_on: isoDate }))
    .min(1)
    .optional(),
  independent_claims: z
    .array(
      z.strictObject({
        claim_no: claimNo,
        elements: z.array(ClaimElement).min(1),
        scope_difference_note: z.string().optional(),
      }),
    )
    .default([]),
  dependent_claims_warning: z.array(z.string()).optional(),
  scope_vs_us: z.string().optional(),
}).superRefine((p, ctx) => {
  if (!p.raw_file && p.parse_state !== 'not_fetched') ctx.addIssue({ code: 'custom', path: ['raw_file'], message: '没有写明原件' });
  if (p.split_problem && p.parse_state !== 'not_split') ctx.addIssue({ code: 'custom', path: ['split_problem'], message: '只有未拆解的才写没有通过的原因' });
  if (p.slots_pending && (p.parse_state === 'not_fetched' || p.parse_state === 'failed')) ctx.addIssue({ code: 'custom', path: ['slots_pending'], message: '没有原文的不标部位待补' });
  if (Boolean(p.slots_checked) !== Boolean(p.slots_checked_claims)) ctx.addIssue({ code: 'custom', path: ['slots_checked'], message: '判断过的部位和依据的权利要求须同时填写' });
  if (p.elements_outdated && (p.parse_state !== 'not_split' || !p.independent_claims.length)) ctx.addIssue({ code: 'custom', path: ['elements_outdated'], message: '只有未拆解、保留着上一次结果的才标 elements_outdated' });
  if ((p.reviewed_by || p.reviewed_on || p.reviewed_hash) && p.parse_state !== 'elements_done') ctx.addIssue({ code: 'custom', path: ['reviewed_by'], message: '只有已拆解的才写核对人和日期' });
  if (p.same_model_review && p.parse_state !== 'elements_done' && !p.elements_outdated) ctx.addIssue({ code: 'custom', path: ['same_model_review'], message: '只有已拆解的才标同模型复核' });
});
export type PatentRecord = z.infer<typeof PatentRecord>;

/** 由程序从原件提取的全文，不手工修改 */
export const PatentText = z.strictObject({
  doc_id: nonEmpty,
  publication: nonEmpty,
  claims: z.array(
    z.strictObject({
      claim_no: claimNo,
      kind: z.enum(CLAIM_KINDS),
      refers_to: z.array(claimNo),
      text: nonEmpty,
      hash: z.string().regex(/^[0-9a-f]{12}$/),
    }),
  ),
  description: z.string(),
  /** 说明书没有取全，只有 description 里的这些是该国原文 */
  description_incomplete: z.literal(true).optional(),
});
export type PatentText = z.infer<typeof PatentText>;

export const OFFICIAL_CHECK_RESULTS = ['一致', '不一致'] as const;
/** 采集结果的最长有效期，超过后恢复为“未覆盖” */
export const COVERAGE_VALID_DAYS = 90;

export const CoverageRecord = z
  .strictObject({
    country: Jurisdiction,
    component_slot: nonEmpty,
    query: nonEmpty,
    data_source: nonEmpty,
    searched_on: isoDate,
    /** 与官方库核对的结果，未核对写 null；只有“一致”才算已覆盖 */
    official_check_result: z.enum(OFFICIAL_CHECK_RESULTS).nullable(),
    official_check_note: nonEmpty.optional(),
    checked_by: nonEmpty.nullable(),
    valid_until: isoDate,
  })
  .superRefine((r, ctx) => {
    if ((r.official_check_result === null) !== (r.checked_by === null)) {
      ctx.addIssue({ code: 'custom', message: '核对结果和核对人须同时填写' });
    }
    if (r.official_check_result === '不一致' && !r.official_check_note) {
      ctx.addIssue({ code: 'custom', message: '核对不一致的，须在 official_check_note 写明差异' });
    }
    const days = (Date.parse(r.valid_until) - Date.parse(r.searched_on)) / 86_400_000;
    if (days < 0 || days > COVERAGE_VALID_DAYS) {
      ctx.addIssue({ code: 'custom', path: ['valid_until'], message: `应在检索日之后 ${COVERAGE_VALID_DAYS} 天以内` });
    }
  });
export type CoverageRecord = z.infer<typeof CoverageRecord>;
export const CoverageFile = z.strictObject({ coverage: z.array(CoverageRecord) });
