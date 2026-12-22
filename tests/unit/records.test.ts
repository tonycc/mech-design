import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { textHash } from '@mech-design/shared';
import { checkLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { Copy, DEMO, DOMAIN, FAMILY, REPO } from '../library.ts';

const errors = (root: string) => checkLibrary(readLibrary(root)).filter((i) => i.level === 'error').map((i) => `${i.where}  ${i.message}`);

describe('样板记录', () => {
  it('虚构知识库没有任何问题', () => {
    expect(checkLibrary(readLibrary(DEMO))).toEqual([]);
  });
  it('仓库里的真实样板专利没有错误', () => {
    const library = readLibrary(REPO);
    expect(errors(REPO)).toEqual([]);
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
const COVERAGE = `${DOMAIN}/records/coverage.yaml`;
const element = (d: any, claim = 0, n = 0) => d.independent_claims[claim].elements[n];

const cases: [name: string, file: string, change: Edit, message: string][] = [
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
  ['未拆解却写了要件', US, (d) => { d.parse_state = 'not_split'; }, '已拆解的权利要求应为 []'],
  ['要件编号重复', US, (d) => { element(d, 0, 1).id = 'US-C1-F1'; }, '要件编号 US-C1-F1 重复'],
  ['标准用语不存在', US, (d) => { element(d).structure_terms = ['no_such_term']; }, '标准用语 no_such_term 不存在'],
  ['原文被改动', US_TEXT, (d) => { d.claims[1].text += ' more'; }, '原文与校验值不符'],
  ['所引权利要求不存在', US_TEXT, (d) => { d.claims[1].refers_to = [9]; }, '所引的 9 无效'],
  ['独立项却引用了别的权利要求', US_TEXT, (d) => { d.claims[2].refers_to = [1]; }, '类型与所引编号矛盾'],
  ['从属项没有写引用', US_TEXT, (d) => { d.claims[1].refers_to = []; }, '类型与所引编号矛盾'],
  ['权利要求编号重复', US_TEXT, (d) => { d.claims.push(d.claims[4]); }, '权利要求编号重复'],
  ['全文与记录不是同一文本', US_TEXT, (d) => { d.publication = 'US20900000001A1'; }, '不是同一件或同一文本'],
  ['拆解文本不在公开号清单', US, (d) => { d.publications = ['US20900000001A1']; }, '不在公开号清单里'],
  ['功能部位不存在', US, (d) => { d.domain_slots = { 'demo-hinge': ['no_slot'] }; }, '没有功能部位 no_slot'],
  ['品类不存在', US, (d) => { d.domain_slots.other = ['x']; }, '品类 other 不存在'],
  ['整个家族没有标部位', US, (d) => { d.domain_slots = {}; }, '按部位查不到它'],
  ['母案不在家族里', US, (d) => { d.relations = [{ parent: 'US1', type: 'continuation' }]; }, '母案 US1 不在家族里'],
  ['国别与编号不符', US, (d) => { d.country = 'JP'; }, 'doc_id 应以国别 JP 开头'],
  ['家族编号不符', US, (d) => { d.family_id = 'OTHER'; }, '与所在家族不一致'],
  ['公开号重复', EP, (d) => { d.publications.push('US9000001B2'); }, '公开号 US9000001B2 重复'],
  ['成员清单多一件', FAM, (d) => { d.members.push('JP1'); }, '成员 JP1 没有可用的记录文件'],
  ['成员清单少一件', FAM, (d) => { d.members.pop(); }, 'CN209000000005 不在成员清单里'],
  ['子构型不存在', FAM, (d) => { d.applicable_architectures = ['x_arch']; }, '没有子构型 x_arch'],
  ['白灯没有查册人', US, (d) => { Object.assign(d.rights[0], { status_light: 'WHITE', official_register_verified: true }); }, '白灯必须有官方登记簿查册人'],
  ['疑似失效标成红灯以外', US, (d) => { d.rights[0].status_light = 'YELLOW'; }, '应为 RED'],
  ['EP 没有写全生效国', EP, (d) => { d.rights.pop(); }, '没有写明这些生效国的状态'],
  ['EP 同一国写两次', EP, (d) => { d.rights[0].countries.push('DE'); }, 'DE 的法律状态重复'],
  ['一国专利写了他国状态', US, (d) => { d.rights[0].countries.push('CN'); }, '法律状态应只有 US 一条'],
  ['未授权却标为有效', US, (d) => { d.grant_state = 'published_only'; }, '不能标为已授权有效'],
  ['多写了字段', US, (d) => { d.extra = 1; }, 'extra'],
  ['同一叫法属于两条用语', SCHEMA, (d) => { d.structure_terms[1].synonyms = ['两片合页板']; }, '同时属于标准用语'],
  ['与通用用语的叫法冲突', SCHEMA, (d) => { d.structure_terms[1].synonyms = ['锥形销端']; }, '同时属于标准用语'],
  ['用语编号与通用用语重复', SCHEMA, (d) => { d.structure_terms[1].id = 'tapered_pin_end'; }, '标准用语编号 tapered_pin_end 重复'],
  ['下位零件当成同义词', SCHEMA, (d) => { d.structure_terms[1].synonyms = ['光轴销']; }, '既是同义词又是所含零件'],
  ['来源的权利要求不存在', KNOWLEDGE, (d) => { d.knowledge[1].sources = ['US90000001#9']; }, '来源 US90000001#9 不存在'],
  ['来源是已删除的权利要求', KNOWLEDGE, (d) => { d.knowledge[1].sources = ['KR1020900000002#3']; }, '来源 KR1020900000002#3 不存在'],
  ['没有来源', KNOWLEDGE, (d) => { d.knowledge[0].sources = []; }, 'sources'],
  ['有数值没有单位', KNOWLEDGE, (d) => { delete d.knowledge[0].unit; }, '有数值就必须写明指标和单位'],
  ['单位不在表内', KNOWLEDGE, (d) => { d.knowledge[0].unit = '毫米'; }, '不在允许的单位表内'],
  ['失效模式没有措施', KNOWLEDGE, (d) => { delete d.knowledge[1].required_measure; }, '失效模式必须写明'],
  ['记录编号重复', KNOWLEDGE, (d) => { d.knowledge[1].record_id = 'DK-DEMO-001'; }, '记录编号 DK-DEMO-001 重复'],
  ['知识的部位不存在', KNOWLEDGE, (d) => { d.knowledge[1].applies_to.component_slots = ['x_slot']; }, '功能部位 x_slot 不存在'],
  ['采集记录重复', COVERAGE, (d) => { d.coverage[1].country = 'US'; }, '采集记录重复'],
  ['采集记录的部位不存在', COVERAGE, (d) => { d.coverage[0].component_slot = 'x_slot'; }, '采集记录的功能部位 x_slot 不存在'],
];

describe('不合格的记录会被拦下', () => {
  let copy: Copy;
  beforeEach(() => { copy = new Copy(); });
  afterEach(() => copy.dispose());

  it.each(cases)('%s', (_name, file, change, message) => {
    expect(errors(copy.edit(file, change).root).join('\n')).toContain(message);
  });
  it('少一份全文文件', () => {
    expect(errors(copy.remove(US_TEXT).root).join('\n')).toMatch(/须同时有[^]*成员 US90000001 没有可用的记录文件/);
  });
  it('母案可以写公开号', () => {
    expect(errors(copy.edit(`${FAMILY}/DE209000000004.yaml`, (d) => { d.relations[0].parent = 'EP9000003A1'; }).root)).toEqual([]);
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
