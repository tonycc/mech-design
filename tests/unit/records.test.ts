import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimContentHash, claimsHash, ConclusionDraft, ConclusionEdit, KNOWLEDGE_KINDS, KnowledgeRecord, textHash } from '@mech-design/shared';
import { checkLibrary, knowledgeHash, languageProblem, mentionedClaims, patentHash, readLibrary } from '@mech-design/wiki-compiler';
import { stringify } from 'yaml';
import { Copy, DEMO, DOMAIN, FAMILY, noSamples, SAMPLES } from '../library.ts';

const errors = (root: string) => checkLibrary(readLibrary(root)).filter((i) => i.level === 'error').map((i) => `${i.where}  ${i.message}`);

describe('样板记录', () => {
  it('虚构知识库没有任何问题', () => {
    expect(checkLibrary(readLibrary(DEMO))).toEqual([]);
  });
  it.skipIf(noSamples)('真实样板专利没有错误', () => {
    const library = readLibrary(SAMPLES);
    expect(errors(SAMPLES)).toEqual([]);
    expect(library.families.flatMap((f) => f.patents).length).toBeGreaterThanOrEqual(6);
  });
});

type Edit = Parameters<Copy['edit']>[1];
const US = `${FAMILY}/US90000001.yaml`;
const US_TEXT = `${FAMILY}/US90000001.text.json`;
const EP = `${FAMILY}/EP90000003.1.yaml`;
const FAM = `${FAMILY}/family.yaml`;
const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const KNOWLEDGE = `${DOMAIN}/records/knowledge/basics.yaml`;
const STRUCTURES = `${DOMAIN}/records/knowledge/structures.yaml`;
const COVERAGE = `${DOMAIN}/records/coverage.yaml`;
const element = (d: any, claim = 0, n = 0) => d.independent_claims[claim].elements[n];
const STANDARD = { ref_id: 'STD-DEMO', kind: 'standard', title: '虚构标准', author_or_publisher: '示例', edition: '2020' };
const claim = (d: any, no: number) => d.claims.find((c: any) => c.claim_no === no);
const setText = (c: any, text: string) => Object.assign(c, { text, hash: textHash(text) });

/** 人确认了权利要求 5 的类型，编号清单也照此改好 */
const confirmFive = (d: any, kind = 'independent', hash = claimsHash(readLibrary(DEMO).families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!.text!.claims)) => {
  d.confirmed_claim_kinds = [{ claim_no: 5, kind, hash, confirmed_by: '示例', confirmed_on: '2026-12-01' }];
  d.to_confirm_claim_numbers = [];
  if (kind === 'independent') d.independent_claim_numbers.push(5);
};
/** 退回重拆：上一次的技术特征留着 */
const returned = (d: any) => Object.assign(d, { parse_state: 'not_split', elements_outdated: true });

const cases: [name: string, file: string, change: Edit, message: string, also?: [file: string, change: Edit]][] = [
  ['已拆解却写了没有通过的原因', US, (d) => { d.split_problem = '漏拆'; }, '只有未拆解的才写'],
  ['没有原文却标部位待补', US, (d) => { d.parse_state = 'failed'; d.independent_claims = []; d.slots_pending = true; }, '没有原文的不标部位待补'],
  ['判断过的部位没有写依据', US, (d) => { delete d.slots_checked_claims; }, '须同时填写'],
  ['未拆解却标同模型复核', US, (d) => { d.parse_state = 'not_split'; d.independent_claims = []; d.same_model_review = true; }, '只有已拆解的才标同模型复核'],
  ['引文有错字', US, (d) => { element(d).source_clause_quote += ' x'; }, '引文在原文中找不到'],
  ['引文混入从属权利要求', US, (d) => { element(d).source_clause_quote = 'wherein a bushing surrounds the pin'; }, 'DEPENDENT_CLAIM_POLLUTION'],
  ['引文混入说明书', US, (d) => { element(d).source_clause_quote = 'lubricated by an oil groove'; }, 'DEPENDENT_CLAIM_POLLUTION'],
  ['引文没有覆盖全文', US, (d) => { d.independent_claims[0].elements.pop(); }, '不等于全文'],
  ['引文顺序颠倒', US, (d) => { d.independent_claims[0].elements.reverse(); }, '不等于全文'],
  ['漏拆一条独立权利要求', US, (d) => { d.independent_claims.pop(); }, '已拆解的权利要求应为 [1, 3]'],
  ['漏报独立权利要求编号', US, (d) => { d.independent_claim_numbers = [1]; }, '独立权利要求编号应为 [1, 3]'],
  ['漏报引用其他主题', US, (d) => { d.cross_reference_claim_numbers = []; }, '引用其他主题的编号应为 [4]'],
  ['漏报待确认', US, (d) => { d.to_confirm_claim_numbers = []; }, '待人工确认的编号应为 [5]'],
  ['已删除的也计入总数', `${FAMILY}/KR1020900000002.yaml`, (d) => { d.total_claims_count = 3; }, '权利要求总数应为 2'],
  ['未拆解却写了技术特征', US, (d) => { d.parse_state = 'not_split'; }, '已拆解的权利要求应为 []'],
  ['已拆解却标着上一次的结果', US, (d) => { d.elements_outdated = true; }, '只有未拆解、保留着上一次结果的才标'],
  ['没有上一次的结果却标着有', US, (d) => { returned(d).independent_claims = []; }, '只有未拆解、保留着上一次结果的才标'],
  ['保留的上一次拆解混入从属权利要求', US, (d) => { returned(d).independent_claims[1].claim_no = 2; }, '保留的上一次拆解只能是独立权利要求 [1, 3]，记录写的是 [1, 2]'],
  ['保留的上一次拆解重复', US, (d) => { returned(d).independent_claims[1].claim_no = 1; }, '记录写的是 [1, 1]'],
  ['保留的上一次拆解引文有错字', US, (d) => { element(returned(d)).source_clause_quote += ' x'; }, '引文在原文中找不到'],
  ['未拆解却写了核对人', US, (d) => { Object.assign(returned(d), { reviewed_by: '示例', reviewed_on: '2026-12-01' }); }, '只有已拆解的才写核对人和日期'],
  ['未拆解却写了核对时的校验值', US, (d) => { returned(d).reviewed_hash = '0123456789ab'; }, '只有已拆解的才写核对人和日期'],
  ['核对时的校验值格式不对', US, (d) => { d.reviewed_hash = 'x'; }, 'reviewed_hash'],
  ['核对日期不是日期', US, (d) => { d.reviewed_on = '昨天'; }, 'reviewed_on'],
  ['设计知识的核对日期不是日期', KNOWLEDGE, (d) => { d.knowledge[0].reviewed_on = '昨天'; }, 'reviewed_on'],
  ['确认了类型却没有改编号清单', US, (d) => { confirmFive(d); d.independent_claim_numbers = [1, 3]; }, '独立权利要求编号应为 [1, 3, 5]'],
  ['确认为独立却没有重新拆解', US, confirmFive, '已拆解的权利要求应为 [1, 3, 5]'],
  ['确认为已删除却仍计入总数', US, (d) => { confirmFive(d, 'deleted'); }, '权利要求总数应为 4'],
  ['确认类型时的原文已变', US, (d) => { confirmFive(d, 'dependent', '0123456789ab'); }, '权利要求 5 的类型是对照以前的原文确认的'],
  ['确认类型的权利要求不存在', US, (d) => { confirmFive(d, 'dependent'); d.confirmed_claim_kinds[0].claim_no = 9; }, '人工确认了类型的权利要求 9 不存在'],
  ['同一条确认了两次类型', US, (d) => { confirmFive(d, 'dependent'); d.confirmed_claim_kinds.push(d.confirmed_claim_kinds[0]); }, '权利要求 5 的类型确认重复'],
  ['把类型确认成待确认', US, (d) => { confirmFive(d, 'to_confirm'); }, 'confirmed_claim_kinds.0.kind'],
  ['技术特征编号重复', US, (d) => { element(d, 0, 1).id = 'US-C1-F1'; }, '技术特征编号 US-C1-F1 重复'],
  ['疑问指向没用到的用语', US, (d) => { element(d).term_doubts = [{ term: 'pin_cap', problem: '名称不够准确' }]; }, '没有用到有疑问的用语 pin_cap'],
  ['标准用语不存在', US, (d) => { element(d).structure_terms = ['no_such_term']; }, '标准用语 no_such_term 不存在'],
  ['原文被改动', US_TEXT, (d) => { d.claims[1].text += ' more'; }, '原文与校验值不符'],
  ['所引权利要求不存在', US_TEXT, (d) => { d.claims[1].refers_to = [9]; }, '所引的 9 无效'],
  ['独立项却引用了别的权利要求', US_TEXT, (d) => { d.claims[2].refers_to = [1]; }, '类型与所引编号矛盾'],
  ['从属项没有写引用', US_TEXT, (d) => { d.claims[1].refers_to = []; }, '类型与所引编号矛盾'],
  ['全文漏了中间的权利要求', US_TEXT, (d) => { d.claims.splice(3, 1); }, '全文文件缺少权利要求 4'],
  ['全文漏了第 1 项', US_TEXT, (d) => { d.claims.shift(); }, '全文文件缺少权利要求 1'],
  ['权利要求循环引用', US_TEXT, (d) => { claim(d, 2).refers_to = [4]; claim(d, 4).refers_to = [2]; }, '权利要求 2 的引用形成循环'],
  ['范围引用少记了编号', US_TEXT, (d) => { setText(claim(d, 5), 'The hinge of any one of claims 1 to 3, wherein the leaves are steel.'); }, '权利要求 5 的原文还引用了 1、2'],
  ['说明书是机器翻译', `${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = 'The pin has a lubricating groove.'; }, '说明书不像韩文'],
  ['权利要求是机器翻译', `${FAMILY}/DE209000000004.text.json`, (d) => { setText(claim(d, 1), Array(12).fill('A hinge with the leaf and the pin.').join(' ')); }, '权利要求像是英文译本'],
  ['权利要求编号重复', US_TEXT, (d) => { d.claims.push(d.claims[4]); }, '权利要求编号重复'],
  ['全文与记录不是同一文本', US_TEXT, (d) => { d.publication = 'US20900000001A1'; }, '不是同一件或同一文本'],
  ['拆解文本不在公开号清单', US, (d) => { d.publications = ['US20900000001A1']; }, '不在公开号清单里'],
  ['功能部位不存在', US, (d) => { d.domain_slots = { 'demo-hinge': ['no_slot'] }; }, '没有功能部位 no_slot'],
  ['品类不存在', US, (d) => { d.domain_slots.other = ['x']; }, '品类 other 不存在'],
  ['整个家族没有标部位', US, (d) => { d.domain_slots = {}; }, '按部位查不到它'],
  ['母案不在家族里', US, (d) => { d.relations = [{ parent: 'US1', type: 'continuation' }]; }, '母案 US1 不在家族里'],
  ['国别与编号不符', US, (d) => { d.country = 'JP'; }, 'doc_id 应以国别 JP 开头'],
  ['家族编号不符', US, (d) => { d.family_id = 'OTHER'; }, '与所在家族不一致'],
  ['专利文件名与编号不符', US, (d) => { d.doc_id = 'US90000009'; }, '文件名与 doc_id US90000009 不一致'],
  ['家族目录名与编号不符', FAM, (d) => { d.family_id = 'OTHER'; }, '目录名与 family_id OTHER 不一致'],
  ['公开号重复', EP, (d) => { d.publications.push('US9000001B2'); }, '公开号 US9000001B2 重复'],
  ['成员清单多一件', FAM, (d) => { d.members.push('JP1'); }, '成员 JP1 没有可用的记录文件'],
  ['成员清单少一件', FAM, (d) => { d.members.pop(); }, 'CN209000000005 不在成员清单里'],
  ['成员清单同一件写两次', FAM, (d) => { d.members.push('US90000001'); }, '成员清单有重复'],
  ['子构型不存在', FAM, (d) => { d.applicable_architectures = ['x_arch']; }, '都没有子构型 x_arch'],
  ['白灯没有查册人', US, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true }); }, '白灯必须有官方登记簿查册人'],
  ['疑似失效没有查册人就标红灯', US, (d) => { Object.assign(d.rights[0], { public_source_status: 'INACTIVE_REPORTED', official_register_verified: true }); }, '应为 YELLOW'],
  ['没有查册却写了登记簿', US, (d) => { d.rights[0].register_name = 'x'; }, '没有查册的不写登记簿和查询编号'],
  ['未授权的查册后标红灯', EP, (d) => { Object.assign(d.rights[0], { status_light: 'RED', official_register_verified: true, checked_by: 'x', checked_on: '2026-12-01' }); }, '只公开未授权的申请不能标红灯'],
  ['已有授权文本，查得有效却标黄灯', US, (d) => { Object.assign(d.rights[0], { public_source_status: 'UNKNOWN', status_light: 'YELLOW', official_register_verified: true, checked_by: 'x', checked_on: '2026-12-01' }); }, '查册有效的应为红灯'],
  ['疑似失效标成红灯以外', US, (d) => { d.rights[0].status_light = 'YELLOW'; }, '应为 RED'],
  ['EP 没有写全生效国', EP, (d) => { d.rights.pop(); }, '没有写明这些生效国的状态'],
  ['没有逐国查册就把其余生效国标白灯', EP, (d) => { Object.assign(d.rights[1], { status_light: 'WHITE', official_register_verified: true, checked_by: 'x', checked_on: '2026-12-01' }); }, 'OTHERS 只能是黄灯'],
  ['其余生效国标红灯', EP, (d) => { d.grant_state = 'granted'; Object.assign(d.rights[1], { status_light: 'RED', public_source_status: 'GRANTED_ACTIVE' }); }, 'OTHERS 只能是黄灯'],
  ['EP 同一国写两次', EP, (d) => { d.rights[0].countries.push('DE'); }, 'DE 的法律状态重复'],
  ['EP 写了不属于生效国的国家', EP, (d) => { d.rights[0].countries.push('US'); }, 'US 不是 EP 专利的生效国'],
  ['一国专利写了他国状态', US, (d) => { d.rights[0].countries.push('CN'); }, '法律状态应只有 US 一条'],
  ['未授权却标为有效', US, (d) => { d.grant_state = 'published_only'; }, '不能标为已授权有效'],
  ['多写了字段', US, (d) => { d.extra = 1; }, 'extra'],
  ['同一叫法属于两条用语', SCHEMA, (d) => { d.structure_terms[1].synonyms = ['两片合页板']; }, '同时属于标准用语'],
  ['与通用用语的叫法冲突', SCHEMA, (d) => { d.structure_terms[1].synonyms = ['锥形销端']; }, '同时属于标准用语'],
  ['用语编号与通用用语重复', SCHEMA, (d) => { d.structure_terms[1].id = 'tapered_pin_end'; }, '标准用语编号 tapered_pin_end 重复'],
  ['下位零件当成同义词', SCHEMA, (d) => { d.structure_terms[1].synonyms = ['光轴销']; }, '既是同义词又是所含零件'],
  ['来源的权利要求不存在', KNOWLEDGE, (d) => { d.knowledge[1].sources = ['US90000001#9']; }, '来源 US90000001#9 不存在'],
  ['来源是已删除的权利要求', KNOWLEDGE, (d) => { d.knowledge[1].sources = ['KR1020900000002#3']; }, '来源 KR1020900000002#3 不存在'],
  ['来源没有登记', KNOWLEDGE, (d) => { d.knowledge[0].sources = ['STD-DEMO#5.3']; }, '来源 STD-DEMO#5.3 不存在'],
  ['来源没有写章节或页码', KNOWLEDGE, (d) => { d.references = [STANDARD]; d.knowledge[0].sources = ['STD-DEMO']; }, '来源 STD-DEMO 不存在'],
  ['来源编号重复', KNOWLEDGE, (d) => { d.references = [STANDARD, STANDARD]; }, '来源编号 STD-DEMO 重复'],
  ['记录编号与专利相同', KNOWLEDGE, (d) => { d.knowledge[0].record_id = 'US90000001'; }, '记录编号 US90000001 与专利编号相同'],
  ['来源编号与专利相同', KNOWLEDGE, (d) => { d.references = [{ ...STANDARD, ref_id: 'US90000001' }]; }, '与专利编号相同'],
  ['来源没有写出版方', KNOWLEDGE, (d) => { d.references = [{ ...STANDARD, author_or_publisher: '' }]; }, 'references.0.author_or_publisher'],
  ['没有来源', KNOWLEDGE, (d) => { d.knowledge[0].sources = []; }, 'sources'],
  ['有数值没有单位', KNOWLEDGE, (d) => { delete d.knowledge[0].unit; }, '有数值就必须写明指标和单位'],
  ['单位不在表内', KNOWLEDGE, (d) => { d.knowledge[0].unit = '毫米'; }, '不在允许的单位表内'],
  ['失效模式没有措施', KNOWLEDGE, (d) => { delete d.knowledge[1].required_measure; }, '失效模式必须写明'],
  ['记录编号重复', KNOWLEDGE, (d) => { d.knowledge[1].record_id = 'DK-DEMO-001'; }, '记录编号 DK-DEMO-001 重复'],
  ['知识的部位不存在', KNOWLEDGE, (d) => { d.knowledge[1].applies_to.component_slots = ['x_slot']; }, '功能部位 x_slot 不存在'],
  ['知识的子构型不存在', KNOWLEDGE, (d) => { d.knowledge[1].applies_to.architectures = ['x_arch']; }, '子构型 x_arch 不存在'],
  ['知识写错子构型', KNOWLEDGE, (d) => { d.knowledge[0].sub_architecture = 'x_arch'; }, 'DK-DEMO-001 的子构型 x_arch 不存在'],
  ['同一指标混用单位', KNOWLEDGE, (d) => { d.knowledge.push({ ...d.knowledge[0], record_id: 'DK-DEMO-003', value: 50, unit: 'um' }); }, `指标 pin_clearance 混用单位：DK-DEMO-003（${KNOWLEDGE}）用 um，DK-DEMO-001（${KNOWLEDGE}）用 mm`],
  ['结构用了不存在的标准用语', STRUCTURES, (d) => { d.knowledge[0].structure_terms.no_such_term = 'yes'; }, 'ST-DEMO-001 的标准用语 no_such_term 不存在'],
  ['结构的部位不存在', STRUCTURES, (d) => { d.knowledge[0].applies_to.component_slots = ['x_slot']; }, 'ST-DEMO-001 的功能部位 x_slot 不存在'],
  ['结构的相关记录不存在', STRUCTURES, (d) => { d.knowledge[0].related_records = ['DK-NONE']; }, '相关记录 DK-NONE 不存在'],
  ['结构的相关记录是另一种结构', STRUCTURES, (d) => { d.knowledge[0].related_records = ['ST-DEMO-002']; }, '相关记录 ST-DEMO-002 不存在，或不是设计知识'],
  ['结构没有写部位', STRUCTURES, (d) => { delete d.knowledge[0].applies_to; }, '结构方案必须写明所属部位'],
  ['结构用了候选用语', SCHEMA, (d) => { d.structure_terms[2].candidate = true; }, 'ST-DEMO-002 用了候选用语 pin_pressed_into_leaf'],
  ['候选用语写了所含零件', SCHEMA, (d) => { d.structure_terms.push({ id: 'pin_cap', kind: '零件', name: '销帽', includes: ['圆帽'], key: true, candidate: true }); }, '候选用语先不写所含零件'],
  ['候选用语与现有叫法相同', SCHEMA, (d) => { d.structure_terms.push({ id: 'pin_cap', kind: '零件', name: '两片合页板', key: true, candidate: true }); }, '同时属于标准用语'],
  ['结构没有写标准用语', STRUCTURES, (d) => { d.knowledge[0].structure_terms = {}; }, '所含的标准用语'],
  ['有没有写成规定以外的值', STRUCTURES, (d) => { d.knowledge[0].structure_terms.two_leaves = 'maybe'; }, 'structure_terms.two_leaves'],
  ['别的知识写了结构字段', KNOWLEDGE, (d) => { d.knowledge[0].structure_terms = { two_leaves: 'yes' }; }, '只用于结构方案'],
  ['失效模式的故障现象没有登记', KNOWLEDGE, (d) => { d.knowledge[1].symptom_tags = ['x_symptom']; }, 'DK-DEMO-002 的故障现象 x_symptom 没有登记'],
  ['失效模式以外写了故障现象', KNOWLEDGE, (d) => { d.knowledge[0].symptom_tags = ['leaf_sagging']; }, 'symptom_tags 只用于失效模式'],
  ['家族的故障现象没有登记', FAM, (d) => { d.symptom_tags = ['x_symptom']; }, '没有登记故障现象 x_symptom'],
  ['故障现象编号重复', SCHEMA, (d) => { d.symptom_tags.push(d.symptom_tags[0]); }, '故障现象 leaf_sagging 重复'],
  ['结构手写各国结论', STRUCTURES, (d) => { d.knowledge[0].literal_check = '美国缺少技术特征'; }, '不写各国结论'],
  ['结构写了严重度', STRUCTURES, (d) => { d.knowledge[0].severity = null; }, '不写各国结论、严重度'],
  ['简称与别的用语重复', SCHEMA, (d) => { d.structure_terms[0].short_name = '压入'; }, '“压入”同时属于标准用语'],
  ['品类没有中文名称', SCHEMA, (d) => { delete d.name; }, 'name'],
  ['部位没有中文名称', SCHEMA, (d) => { delete d.component_slots[0].name; }, 'component_slots.0.name'],
  ['部位编号重复', SCHEMA, (d) => { d.component_slots.push({ id: 'pin_joint', name: '另一处' }); }, '部位 pin_joint 重复'],
  ['部位名称重复', SCHEMA, (d) => { d.component_slots.push({ id: 'other_slot', name: '销轴连接' }); }, '“销轴连接”重复'],
  ['故障现象同名', SCHEMA, (d) => { d.symptom_tags.push({ id: 'other', name: '页板下垂' }); }, '故障现象的名称“页板下垂”重复'],
  ['结构的相关记录只适用于其他部位', SCHEMA, (d) => { d.component_slots.push({ id: 'other_slot', name: '其他部位' }); }, 'ST-DEMO-001 的相关记录 DK-DEMO-002 只适用于其他部位', [KNOWLEDGE, (d: any) => { d.knowledge[1].applies_to.component_slots = ['other_slot']; }]],
  ['写了没有上位用语，却写了有具体零件', SCHEMA, (d) => { d.structure_terms.push({ id: 'spring_pin', kind: '零件', name: '弹簧销', key: false }); }, 'ST-DEMO-001 写了没有 pin_joins_leaves，却写了有或须判断它所含的 spring_pin', [STRUCTURES, (d: any) => { Object.assign(d.knowledge[0].structure_terms, { pin_joins_leaves: 'no', spring_pin: 'yes' }); }]],
  ['采集记录重复', COVERAGE, (d) => { d.coverage[1].country = 'US'; }, '采集记录重复'],
  ['官方核对结果不是规定的两种', COVERAGE, (d) => { d.coverage[0].official_check_result = '基本一致'; }, 'official_check_result'],
  ['核对不一致却没写差异', COVERAGE, (d) => { d.coverage[0].official_check_result = '不一致'; }, 'official_check_note'],
  ['写了核对结果没写核对人', COVERAGE, (d) => { d.coverage[0].checked_by = null; }, '核对结果和核对人须同时填写'],
  ['采集记录的国家写成 EP', COVERAGE, (d) => { d.coverage[0].country = 'EP'; }, '须写具体国家'],
  ['采集记录的国家代码写错', COVERAGE, (d) => { d.coverage[0].country = 'UK'; }, 'UK 不是有效的两位国家代码'],
  ['专利的国别代码写错', US, (d) => { d.country = 'UK'; }, 'UK 不是有效的国家或地区局代码'],
  ['法律状态的国家代码写错', EP, (d) => { d.rights[0].countries.push('UK'); }, 'UK 不是有效的国家或地区局代码'],
  ['采集有效期超过 90 天', COVERAGE, (d) => { d.coverage[0].valid_until = '2027-03-02'; }, '90 天以内'],
  ['采集有效期早于检索日', COVERAGE, (d) => { d.coverage[0].valid_until = '2026-11-30'; }, '90 天以内'],
  ['采集记录的部位不存在', COVERAGE, (d) => { d.coverage[0].component_slot = 'x_slot'; }, '采集记录的功能部位 x_slot 不存在'],
];

describe('不合格的记录会被拦下', () => {
  let copy: Copy;
  beforeEach(() => { copy = new Copy(); });
  afterEach(() => copy.dispose());

  it.each(cases)('%s', (_name, file, change, message, also) => {
    if (also) copy.edit(...also);
    expect(errors(copy.edit(file, change).root).join('\n')).toContain(message);
  });
  it('退回后保留上一次的结果、确认类型、写明核对人和日期的都合格', () => {
    expect(errors(copy.edit(US, returned).root)).toEqual([]);
    copy.edit(US, (d) => { d.parse_state = 'elements_done'; delete d.elements_outdated; confirmFive(d, 'dependent'); Object.assign(d, { reviewed_by: '示例', reviewed_on: '2026-12-01' }); });
    expect(errors(copy.root)).toEqual([]);
    // 只有核对人的不报错，页面上仍算没有核对
    copy.edit(US, (d) => { delete d.reviewed_on; });
    expect(errors(copy.root)).toEqual([]);
  });
  it('去掉一个没有专利涉及的部位，只提示判断过它的专利，不拦下；还标着它的照样拦下', () => {
    copy.edit(US, (d) => { d.slots_checked['demo-hinge'].push('gone_slot'); });
    expect(checkLibrary(readLibrary(copy.root)).map((i) => `${i.level} ${i.message}`)).toEqual([expect.stringMatching(/^warning slots_checked 里的 gone_slot 已不在 demo-hinge 的部位清单里/)]);
    copy.edit(US, (d) => { d.domain_slots['demo-hinge'].push('gone_slot'); });
    expect(errors(copy.root).join('\n')).toContain('demo-hinge 没有功能部位 gone_slot');
  });
  it('核对后内容改过，或没有校验值的，只提示、不拦下；只改标准用语的不提示', () => {
    const notes = () => checkLibrary(readLibrary(copy.root)).map((i) => `${i.level} ${i.message}`);
    const patentOf = () => readLibrary(copy.root).families.flatMap((f) => f.patents).find((p) => p.record.doc_id === 'US90000001')!;
    const signed = { reviewed_by: '示例', reviewed_on: '2026-12-01' };
    copy.edit(US, (d) => { Object.assign(d, signed); }).edit(KNOWLEDGE, (d) => { Object.assign(d.knowledge[1], signed); });
    expect(notes()).toEqual([expect.stringMatching(/^warning 写了核对人和日期，没有核对时的校验值/), expect.stringMatching(/^warning DK-DEMO-002 写了核对人和日期，没有核对时的校验值/)]);
    const library = readLibrary(copy.root);
    const knowledge = library.knowledge.find((k) => k.record.record_id === 'DK-DEMO-002')!.record;
    copy.edit(US, (d) => { d.reviewed_hash = patentHash(patentOf()); }).edit(KNOWLEDGE, (d) => { d.knowledge[1].reviewed_hash = knowledgeHash(library, knowledge); });
    expect(notes()).toEqual([]);
    copy.edit(US, (d) => { element(d, 0, 1).structure_terms.pop(); });
    expect(notes()).toEqual([]);
    copy.edit(US, (d) => { element(d).feature = '改过的说明'; }).edit(KNOWLEDGE, (d) => { d.knowledge[1].conditions = '改过'; });
    expect(notes()).toEqual([expect.stringMatching(/^warning 核对后内容改过/), expect.stringMatching(/^warning DK-DEMO-002 核对后内容改过/)]);
  });
  it('须审定的设计知识，提示由研发负责人审定，不说在门户核对', () => {
    copy.edit(KNOWLEDGE, (d) => { Object.assign(d.knowledge[0], { reviewed_by: '示例', reviewed_on: '2026-12-01' }); });
    expect(checkLibrary(readLibrary(copy.root)).map((i) => i.message)).toEqual(['DK-DEMO-001 写了核对人和日期，没有核对时的校验值，按未经人工核对显示，须由研发负责人审定']);
  });
  it('结构引用另一品类的记录', () => {
    mkdirSync(copy.path('domains/demo-two/records/knowledge'), { recursive: true });
    copy.write('domains/demo-two/domain_schema.yaml', 'name: 另一品类\ncomponent_slots: [{id: slot_two, name: 部位二}]\nstructure_terms: []\n');
    renameSync(copy.path(KNOWLEDGE), copy.path('domains/demo-two/records/knowledge/basics.yaml'));
    expect(errors(copy.root).join('\n')).toContain('ST-DEMO-001 的相关记录 DK-DEMO-002 属于另一品类 demo-two');
  });
  it('两个品类同名', () => {
    mkdirSync(copy.path('domains/demo-two'));
    copy.write('domains/demo-two/domain_schema.yaml', 'name: 合页（虚构示例）\ncomponent_slots: [{id: slot_two, name: 部位二}]\nstructure_terms: []\n');
    expect(errors(copy.root).join('\n')).toContain('“合页（虚构示例）”重复');
  });
  it('通用的失效模式可以用品类登记的故障现象，没登记的仍报错', () => {
    mkdirSync(copy.path('common/records/knowledge'), { recursive: true });
    renameSync(copy.path(KNOWLEDGE), copy.path('common/records/knowledge/basics.yaml'));
    expect(errors(copy.root)).toEqual([]);
    copy.edit('common/records/knowledge/basics.yaml', (d) => { d.knowledge[1].symptom_tags = ['x_symptom']; });
    expect(errors(copy.root).join('\n')).toContain('故障现象 x_symptom 没有登记');
  });
  it('家族用到的现象没有对应失效模式时给出提示，不阻断导入', () => {
    copy.edit(KNOWLEDGE, (d) => { d.knowledge[1].symptom_tags = []; });
    expect(errors(copy.root)).toEqual([]);
    expect(checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'warning').map((i) => i.message)).toContain('故障现象 leaf_sagging 没有对应的失效模式，按现象只能查到专利');
  });
  describe('通用知识的部位和子构型须是某个品类登记过的', () => {
    const COMMON_KNOWLEDGE = 'common/records/knowledge/basics.yaml';
    beforeEach(() => {
      mkdirSync(copy.path('common/records/knowledge'), { recursive: true });
      renameSync(copy.path(KNOWLEDGE), copy.path(COMMON_KNOWLEDGE));
      // 另一品类没有定出子构型，不影响按已定出的查
      mkdirSync(copy.path('domains/demo-two'));
      copy.write('domains/demo-two/domain_schema.yaml', 'name: 另一品类\ncomponent_slots: [{id: slot_two, name: 部位二}]\nstructure_terms: []\n');
    });
    it('用任一品类的部位都可以', () => {
      copy.edit(COMMON_KNOWLEDGE, (d) => { d.knowledge[1].applies_to.component_slots = ['pin_joint', 'slot_two']; });
      expect(errors(copy.root)).toEqual([]);
    });
    it.each([
      ['部位', (d: any) => { d.knowledge[1].applies_to.component_slots = ['x_slot']; }, 'DK-DEMO-002 的功能部位 x_slot 不存在'],
      ['适用的子构型', (d: any) => { d.knowledge[1].applies_to.architectures = ['x_arch']; }, 'DK-DEMO-002 的子构型 x_arch 不存在'],
      ['所属的子构型', (d: any) => { d.knowledge[0].sub_architecture = 'x_arch'; }, 'DK-DEMO-001 的子构型 x_arch 不存在'],
    ])('写错%s', (_name, change, message) => {
      expect(errors(copy.edit(COMMON_KNOWLEDGE, change).root).join('\n')).toContain(message);
    });
    it('同一指标在通用和品类里用了不同单位', () => {
      copy.write(KNOWLEDGE, stringify({ knowledge: [{ record_id: 'DK-DEMO-003', kind: 'baseline', statement: '另一处间隙', metric: 'pin_clearance', value: 50, unit: 'um', sources: ['US90000001#description'], conditions: '虚构示例', credibility: '虚构示例', reviewed_by: null }] }));
      expect(errors(copy.root).join('\n')).toContain(`指标 pin_clearance 混用单位：DK-DEMO-001（${COMMON_KNOWLEDGE}）用 mm，DK-DEMO-003（${KNOWLEDGE}）用 um`);
    });
  });
  it('品类没有定出子构型时，品类的知识不查子构型；通用知识也没有可查的就不查', () => {
    copy.edit(SCHEMA, (d) => {
      delete d.sub_architectures;
      for (const s of d.structure_options) delete s.sub_architectures;
    });
    copy.edit(KNOWLEDGE, (d) => { d.knowledge[0].sub_architecture = 'any_arch'; });
    copy.edit(FAM, (d) => { d.applicable_architectures = ['any_arch']; });
    expect(errors(copy.root).filter((e) => e.includes('子构型'))).toEqual([]);
  });
  describe('两个品类共用的家族', () => {
    const shared = (schema: string) => {
      mkdirSync(copy.path('domains/demo-two'));
      copy.write('domains/demo-two/domain_schema.yaml', `name: 另一品类\ncomponent_slots: [{id: slot_two, name: 部位二}]\nstructure_terms: []\n${schema}`);
      copy.edit(US, (d) => { d.domain_slots['demo-two'] = ['slot_two']; });
    };
    it('都定出了子构型时，写错的报错', () => {
      shared('sub_architectures: [{id: arch_two}]\n');
      copy.edit(FAM, (d) => { d.applicable_architectures = ['butt_hinge', 'x_arch']; });
      const found = errors(copy.root);
      expect(found.join('\n')).toContain('相关品类都没有子构型 x_arch');
      expect(found.join('\n')).not.toContain('butt_hinge');
    });
    it('有一个品类没有定出子构型时不查', () => {
      shared('');
      copy.edit(FAM, (d) => { d.applicable_architectures = ['x_arch']; });
      expect(errors(copy.root)).toEqual([]);
    });
  });
  it('结构方案放进通用部分', () => {
    mkdirSync(copy.path('common/records/knowledge'), { recursive: true });
    renameSync(copy.path(STRUCTURES), copy.path('common/records/knowledge/structures.yaml'));
    expect(errors(copy.root).join('\n')).toContain('ST-DEMO-001 是结构方案，须放在所属品类里');
  });
  it('少一份全文文件', () => {
    expect(errors(copy.remove(US_TEXT).root).join('\n')).toMatch(/须同时有[^]*成员 US90000001 没有可用的记录文件/);
  });
  it('整件都是英文译本，语种也照着标成英文', () => {
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => {
      d.description = 'The pin has a lubricating groove.';
      setText(claim(d, 1), 'A hinge comprising two leaves and a pin joining the leaves.');
      setText(claim(d, 2), 'The hinge of claim 1, wherein a bushing surrounds the pin.');
    });
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.text_language = 'en'; element(d).source_clause_quote = 'A hinge comprising two leaves and a pin joining the leaves.'; });
    expect(errors(copy.root)).toEqual([expect.stringContaining('KR 的专利原文不会是 en')]);
  });
  it('全文是空的', () => {
    copy.edit(US_TEXT, (d) => { d.claims = []; });
    copy.edit(US, (d) => { Object.assign(d, { total_claims_count: 0, independent_claim_numbers: [], cross_reference_claim_numbers: [], to_confirm_claim_numbers: [], independent_claims: [] }); });
    expect(errors(copy.root).join('\n')).toContain('没有独立权利要求');
  });
  it('漏掉一条独立权利要求，记录也照着漏写', () => {
    copy.edit(US_TEXT, (d) => { d.claims = d.claims.filter((c: any) => c.claim_no !== 3 && c.claim_no !== 5); });
    copy.edit(US, (d) => { Object.assign(d, { total_claims_count: 3, independent_claim_numbers: [1], to_confirm_claim_numbers: [] }); d.independent_claims.pop(); });
    expect(errors(copy.root).join('\n')).toContain('全文文件缺少权利要求 3');
  });
  const misplaced: [string, (c: Copy) => void, string][] = [
    ['records 目录名写错', (c) => renameSync(c.path(`${DOMAIN}/records`), c.path(`${DOMAIN}/record`)), `${DOMAIN}/record  名称不符合约定`],
    ['专利目录名写错', (c) => renameSync(c.path(`${DOMAIN}/records/patents`), c.path(`${DOMAIN}/records/patent`)), `${DOMAIN}/records/patent  名称不符合约定`],
    ['采集记录的后缀写错', (c) => renameSync(c.path(COVERAGE), c.path(`${DOMAIN}/records/coverage.yml`)), 'coverage.yml  名称不符合约定'],
    ['知识文件的后缀写错', (c) => renameSync(c.path(KNOWLEDGE), c.path(`${DOMAIN}/records/knowledge/basics.yml`)), 'basics.yml  名称不符合约定'],
    ['知识文件放进子目录', (c) => { mkdirSync(c.path(`${DOMAIN}/records/knowledge/sub`)); renameSync(c.path(KNOWLEDGE), c.path(`${DOMAIN}/records/knowledge/sub/basics.yaml`)); }, 'knowledge/sub  这里只能放文件'],
    ['专利没有放进家族目录', (c) => writeFileSync(c.path(`${DOMAIN}/records/patents/US1.yaml`), ''), 'US1.yaml  这里只能放目录'],
    ['家族目录里多了别的文件', (c) => writeFileSync(c.path(`${FAMILY}/US1.yml`), ''), 'US1.yml  名称不符合约定'],
    ['通用用语的文件名写错', (c) => renameSync(c.path('common/structure_terms.yaml'), c.path('common/terms.yaml')), 'common/terms.yaml  名称不符合约定'],
  ];
  it.each(misplaced)('%s', (_name, change, message) => {
    change(copy);
    expect(errors(copy.root).join('\n')).toContain(message);
  });
  it('母案可以写公开号', () => {
    expect(errors(copy.edit(`${FAMILY}/DE209000000004.yaml`, (d) => { d.relations[0].parent = 'EP9000003A1'; }).root)).toEqual([]);
  });
  it('家族以外的母案须注明原因', () => {
    const relation = (r: object) => errors(copy.edit(US, (d) => { d.relations = [r]; }).root).join('\n');
    expect(relation({ parent: 'US61000000', type: 'provisional', outside_family: 'provisional' })).toBe('');
    expect(relation({ parent: 'US9000001B2', type: 'continuation', outside_family: 'unpublished' })).toContain('已在家族里');
  });
  it('两个品类共用的家族，子构型只要其中一个有', () => {
    mkdirSync(copy.path('domains/demo-two'));
    copy.write('domains/demo-two/domain_schema.yaml', 'name: 另一品类\ncomponent_slots: [{id: slot_two, name: 部位二}]\nstructure_terms: []\nsub_architectures: [{id: arch_two}]\n');
    copy.edit(US, (d) => { d.domain_slots['demo-two'] = ['slot_two']; });
    expect(errors(copy.root)).toEqual([]);
  });
  it('标准、论文登记后可以作为来源', () => {
    copy.edit(KNOWLEDGE, (d) => { d.references = [STANDARD]; d.knowledge[0].sources = ['STD-DEMO#5.3', 'US90000001#1']; });
    expect(errors(copy.root)).toEqual([]);
  });
  it('YAML 写坏了', () => {
    expect(errors(copy.write(KNOWLEDGE, 'knowledge: [').root).join('\n')).toContain('无法读取');
  });
  it('同一件专利放在两处', () => {
    const library = readLibrary(copy.root);
    library.families.push(library.families[0]!);
    expect(checkLibrary(library).map((i) => i.message).join('\n')).toMatch(/家族编号 FAM-DEMO 重复[^]*专利编号 US90000001 重复/);
  });
  it('原件缺失只提示，不拦截', () => {
    const issues = checkLibrary(readLibrary(copy.remove(`${DOMAIN}/raw`).root));
    expect(issues).toHaveLength(5);
    expect(issues.every((i) => i.level === 'warning' && i.message.startsWith('原件缺失'))).toBe(true);
  });
});

it('校验值忽略各类空白', () => {
  expect(textHash('a b\u3000c\u00a0d\u200be\ufefff\u0085\n')).toBe(textHash('abcdef'));
  expect(textHash('abc')).not.toBe(textHash('abd'));
});

describe('结论绑定的校验值', () => {
  const e = { id: 'F1', source_clause_quote: 'a pin', feature: '销轴', structure_terms: ['pin'], covered_mechanical_species: ['光轴销'] };
  const base = claimContentHash('a pin', [e]);
  it('只换标准用语不变', () => {
    expect(claimContentHash('a  pin', [{ ...e, structure_terms: ['other'] }])).toBe(base);
  });
  it.each([{ feature: '轴' }, { genus_term: 'pin' }, { covered_mechanical_species: ['弹簧销'] }, { source_clause_quote: 'pin' }])('改技术特征 %o 就变', (change) => {
    expect(claimContentHash('a pin', [{ ...e, ...change }])).not.toBe(base);
  });
});

describe('从原文识别引用编号', () => {
  it.each([
    ['any one of claims 1 to 3', [1, 2, 3]],
    ['according to claim 4 or 5', [4, 5]],
    ['nach einem der Ansprüche 2 bis 4', [2, 3, 4]],
    ['nach Anspruch 4 oder 5', [4, 5]],
    ['根据权利要求1～3中的任意一项', [1, 2, 3]],
    ['如申請專利範圍第1或2項', [1, 2]],
    ['如請求項第2至4項', [2, 3, 4]],
    ['請求項１から４のいずれか１項', [1, 2, 3, 4]],
    ['제1항 내지 제3항 중 어느 한 항', [1, 2, 3]],
    ['제1항 또는 제2항에 있어서', [1, 2]],
    ['a gap of 10 to 20 mm', []],
  ])('%s', (text, expected) => {
    expect([...mentionedClaims(text)].sort((a, b) => a - b)).toEqual(expected);
  });
});

it('语种不符能认出来，牌号和少量外文不影响', () => {
  expect(languageProblem('销轴采用 SUS303 不锈钢，两片页板对称布置', 'zh-CN')).toBeUndefined();
  expect(languageProblem('ピンはステンレス鋼製である', 'zh-CN')).toBe('不像中文');
  expect(languageProblem('销轴连接两片页板', 'ja')).toBe('不像日文');
  expect(languageProblem('', 'ko')).toBeUndefined();
});

describe('没有通过检查的单条结论', () => {
  const base = { statement: '示例结论', credibility: '示例' };
  /** 表单里填不了、必须由草稿带来的 */
  const NEEDED: Partial<Record<(typeof KNOWLEDGE_KINDS)[number], object>> = {
    failure_mode: { applies_to: { component_slots: ['pin_joint'] } },
    structure: { applies_to: { component_slots: ['pin_joint'] }, structure_terms: { two_leaves: 'yes' } },
  };
  it.each(KNOWLEDGE_KINDS)('%s：收下的草稿，填好表单就能写成合格的记录', (kind) => {
    const { record } = ConclusionDraft.parse({ domain: 'demo-hinge', record: { ...base, kind, ...NEEDED[kind] } });
    const { requiredMeasure, metric: _m, value: _v, unit: _u, version: _version, ...form } = ConclusionEdit.parse({ version: '000000000000', statement: '改好的结论', conditions: '示例', sources: ['US90000001#1'], value: null, ...(kind === 'failure_mode' ? { requiredMeasure: '示例措施' } : {}) });
    const failure = kind === 'failure_mode' ? { severity: null, required_measure: requiredMeasure } : {};
    expect(KnowledgeRecord.safeParse({ ...record, ...form, ...failure, record_id: 'DK-MAN-0001', reviewed_by: null }).error).toBeUndefined();
  });
  it.each(Object.keys(NEEDED))('%s 缺了表单里填不了的必填项，不收', (kind) => {
    expect(ConclusionDraft.safeParse({ domain: 'demo-hinge', record: { ...base, kind } }).success).toBe(false);
  });
  it('表单里去不掉的多余字段，也不收', () => {
    expect(ConclusionDraft.safeParse({ domain: 'demo-hinge', record: { ...base, kind: 'structure', ...NEEDED.structure, required_measure: '示例措施' } }).success).toBe(false);
  });
  it('不收严重度', () => {
    expect(ConclusionDraft.safeParse({ domain: 'demo-hinge', record: { ...base, kind: 'failure_mode', ...NEEDED.failure_mode, severity: 'high' } }).success).toBe(false);
  });
});
