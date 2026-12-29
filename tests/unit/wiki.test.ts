import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLibrary, expandRights, readLibrary, renderPages, type WikiPage } from '@mech-design/wiki-compiler';
import { textHash } from '@mech-design/shared';
import { Copy, DOMAIN, FAMILY } from '../library.ts';

let copy: Copy;
beforeEach(() => { copy = new Copy(); });
afterEach(() => copy.dispose());

const BASICS = `${DOMAIN}/records/knowledge/basics.yaml`;
const STRUCTURES = `${DOMAIN}/records/knowledge/structures.yaml`;
const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const COVERAGE = `${DOMAIN}/records/coverage.yaml`;
const US = `${FAMILY}/US90000001.yaml`;
const [STATUS, SLOT, SOURCE] = ['status/demo-hinge', 'slot/demo-hinge/pin_joint', 'source/FAM-DEMO'] as const;
const text = (file: string) => readFileSync(copy.path(file), 'utf8');
const pages = () => new Map(renderPages(readLibrary(copy.root)).map((p) => [p.slug, p]));
const bodyOf = (slug: string) => pages().get(slug)!.body;
/** 与 before 不同、新增和去掉的页面 */
const changed = (before: Map<string, WikiPage>) => {
  const now = pages();
  return [...new Set([...before.keys(), ...now.keys()])].filter((slug) => JSON.stringify(before.get(slug)) !== JSON.stringify(now.get(slug))).sort();
};
const errors = () => checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'error').map((i) => i.message);
const swap = (file: string, from: string, to: string) => {
  expect(text(file)).toContain(from);
  copy.write(file, text(file).replace(from, to));
};
const OTHER = `${DOMAIN}/records/patents/FAM-OTHER`;
/** 另加一个部位和只属于它的一个家族 */
function addFamily() {
  cpSync(copy.path(FAMILY), copy.path(OTHER), { recursive: true });
  for (const f of readdirSync(copy.path(OTHER))) if (!/^(family|US90000001)/.test(f)) copy.remove(`${OTHER}/${f}`);
  renameSync(copy.path(`${OTHER}/US90000001.yaml`), copy.path(`${OTHER}/US90000009.yaml`));
  renameSync(copy.path(`${OTHER}/US90000001.text.json`), copy.path(`${OTHER}/US90000009.text.json`));
  copy.edit(`${OTHER}/family.yaml`, (d) => { Object.assign(d, { family_id: 'FAM-OTHER', title: '另一个家族' }); d.members = d.members.filter((m: any) => (m.doc_id ?? m) === 'US90000001').map((m: any) => (typeof m === 'string' ? 'US90000009' : { ...m, doc_id: 'US90000009' })); });
  copy.write(`${OTHER}/US90000009.yaml`, text(`${OTHER}/US90000009.yaml`).replaceAll('US90000001', 'US90000009').replaceAll('US9000001B2', 'US9000009B2').replaceAll('US20900000001A1', 'US20900000009A1').replaceAll('FAM-DEMO', 'FAM-OTHER').replaceAll('pin_joint', 'leaf_stop'));
  copy.write(`${OTHER}/US90000009.text.json`, text(`${OTHER}/US90000009.text.json`).replaceAll('US90000001', 'US90000009').replaceAll('US9000001B2', 'US9000009B2'));
  copy.edit(SCHEMA, (d) => { d.component_slots.push({ id: 'leaf_stop', name: '限位' }); });
}

it('每个品类一页各国法律状态，每个部位和家族各一页；同样的记录写出的页面相同', () => {
  const before = pages();
  expect([[...before.keys()].sort(), errors()]).toEqual([[SLOT, SOURCE, STATUS].sort(), []]);
  expect(changed(before)).toEqual([]);
});

describe('记录改了，哪些页面跟着变', () => {
  it.each<[string, () => void, string[]]>([
    ['专利的法律状态', () => copy.edit(US, (d) => { d.rights[0].note = '新的备注'; }), [STATUS, SLOT, SOURCE]],
    ['权利要求技术特征', () => copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '新的译述'; }), [STATUS, SLOT, SOURCE]],
    ['引用了它的设计知识', () => swap(BASICS, '销轴磨损后页板下垂', '页板下垂'), [SLOT, SOURCE]],
    ['结构方案', () => copy.edit(STRUCTURES, (d) => { d.knowledge[0].conditions = '新的条件'; }), [SLOT]],
    ['用语的名称', () => swap('common/structure_terms.yaml', '带锥度的销轴端部', '锥形的销轴端部'), [SLOT, SOURCE]],
    ['品类的名称', () => copy.edit(SCHEMA, (d) => { d.name = '合页改名'; }), [STATUS, SLOT, SOURCE]],
    ['采集记录', () => copy.edit(COVERAGE, (d) => { (d.coverage ?? d)[0].query = '新的检索式'; }), [STATUS, SLOT]],
    ['新增一条设计知识', () => copy.edit(BASICS, (d) => { d.knowledge.push({ ...d.knowledge[1], record_id: 'DK-DEMO-009' }); }), [SLOT, SOURCE]],
  ])('%s', (_name, change, expected) => {
    const before = pages();
    change();
    expect([errors(), changed(before)]).toEqual([[], [...expected].sort()]);
  });
  it('只有引用它的页面变，别的家族和部位不受影响', () => {
    addFamily();
    expect(errors()).toEqual([]);
    const before = pages();
    copy.edit(`${OTHER}/US90000009.yaml`, (d) => { d.rights[0].note = '新的备注'; });
    expect(changed(before)).toEqual([STATUS, 'slot/demo-hinge/leaf_stop', 'source/FAM-OTHER'].sort());
  });
  it('新增和移除家族、部位改名', () => {
    const before = pages();
    addFamily();
    expect(changed(before)).toEqual([STATUS, 'slot/demo-hinge/leaf_stop', 'source/FAM-OTHER'].sort());
    copy.edit(SCHEMA, (d) => { d.component_slots[1].name = '限位块'; });
    expect(pages().get('slot/demo-hinge/leaf_stop')!.title).toBe('限位块');
    copy.remove(OTHER);
    expect([...pages().keys()].sort()).toEqual([...before.keys(), 'slot/demo-hinge/leaf_stop'].sort());
  });
  it('不影响内容的改动不算：注释、键的先后、同义词', () => {
    const before = pages();
    copy.write(BASICS, `# 说明\n${text(BASICS)}`);
    copy.edit(US, (d) => { const { doc_id, ...rest } = structuredClone(d); for (const k of Object.keys(d)) delete d[k]; Object.assign(d, rest, { doc_id }); });
    copy.edit('common/structure_terms.yaml', (d) => { (d.structure_terms ?? d)[0].synonyms.push('另一种说法'); });
    expect([errors(), changed(before)]).toEqual([[], []]);
  });
});

it('两个部位的名称只差大小写时报错', () => {
  copy.edit(SCHEMA, (d) => { d.component_slots.push({ id: 'a2', name: 'Pin' }, { id: 'a3', name: 'PIN' }); });
  expect(errors()).toEqual(['功能部位的名称“PIN”与“Pin”只差大小写或写法，请区分开']);
});

describe('内容', () => {
  it('每个国家都列出结果；未覆盖的国家不与已采集的合成一列', () => {
    const patent = readLibrary(copy.root).families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!;
    copy.edit(US, (d) => { d.rights.push({ ...d.rights[0], countries: ['JP'] }); });
    const head = bodyOf(SLOT).split('\n').find((l) => l.startsWith('| 结构 |'))!;
    // 日本与美国的比对结果完全相同，只是没有采集
    expect(head.split('|').map((c) => c.trim())).toEqual(expect.arrayContaining(['JP', 'US']));
    for (const { country } of expandRights(patent.record)) expect(head).toMatch(new RegExp(`\\b${country}\\b`));
  });
  it('结果和采集范围都相同的国家合成一列，每个国家都写明', () => {
    copy.edit(US, (d) => { d.rights.push({ ...d.rights[0], countries: ['JP'] }, { ...d.rights[0], countries: ['TW'] }); });
    expect(bodyOf(STATUS)).toMatch(/\| 专利 \| 家族 \|.* JP、TW \|/);
  });
  it('如实写明未覆盖、未拆解和未经人工核对；0 件不写成没有风险', () => {
    expect(bodyOf(SLOT)).toMatch(/CN、KR：未覆盖，没有采集记录/);
    expect(bodyOf(SOURCE)).toMatch(/未拆解，没有参与比对[^]*未经人工核对/);
    copy.edit(SCHEMA, (d) => { d.component_slots.push({ id: 'empty', name: '空部位' }); });
    expect(bodyOf('slot/demo-hinge/empty')).toMatch(/不代表没有风险[^]*没有列出的国家都未覆盖[^]*还没有录入结构方案[^]*库里没有查到专利，不代表没有风险/);
  });
  it('技术特征引文逐字照录，写明所引的记录', () => {
    const { independent_claims } = readLibrary(copy.root).families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!.record;
    for (const e of independent_claims.flatMap((c) => c.elements)) expect(bodyOf(SOURCE)).toContain(`> ${e.source_clause_quote}`);
    expect(pages().get(SOURCE)!.citations.map((c) => c.record)).toEqual(expect.arrayContaining(['FAM-DEMO', 'US90000001', 'DK-DEMO-002']));
  });
  it('从专利提炼的：逐字引文按出处列出，同一句只写一次；来源变了只加提示；校验值本身的变动不影响页面', () => {
    const QUOTE = 'The pin is lubricated by an oil groove.';
    const add = (hash: string) => copy.edit(BASICS, (d) => {
      d.knowledge = d.knowledge.filter((k: any) => k.record_id !== 'DK-DEMO-009');
      d.knowledge.push({
        record_id: 'DK-DEMO-009', kind: 'failure_mode', statement: '销轴磨损', severity: null, required_measure: '开油槽', symptom_tags: ['leaf_sagging'], applies_to: { component_slots: ['pin_joint'] }, conditions: '虚构示例', credibility: '专利披露，无实测数据', reviewed_by: null,
        sources: ['US90000001#description'], source_quotes: [{ source: 'US90000001#description', text: QUOTE }, { source: 'US90000001#description', text: QUOTE, measure: true }], source_basis: { texts: { 'US90000001#description': hash } },
      });
    });
    add(textHash(QUOTE));
    expect(errors()).toEqual([]);
    const fresh = bodyOf(SOURCE);
    for (const body of [fresh, bodyOf(SLOT)]) {
      expect(body.split(`  - 引文 [US90000001#description]：\n\n    > ${QUOTE}\n`)).toHaveLength(2);
      expect(body).toMatch(/\*\* 销轴磨损 \[DK-DEMO-009\]\n  - 未经人工核对，研发负责人未审定\n/);
      expect(body).not.toContain(textHash(QUOTE));
    }
    add('000000000000');
    expect(bodyOf(SOURCE)).toBe(fresh);
    copy.edit(`${FAMILY}/US90000001.text.json`, (d) => { d.description = 'Other words.'; });
    expect(bodyOf(SOURCE)).toMatch(/\*\* 销轴磨损 \[DK-DEMO-009\]\n  - 来源已变；未经人工核对，研发负责人未审定\n/);
    expect(bodyOf(SOURCE)).toContain(`> ${QUOTE}`);
  });
  it('不写今天的日期，也不判断采集记录今天有没有过期', () => {
    expect(bodyOf(SLOT)).toContain('有效期至 2027-03-01');
    expect(bodyOf(SLOT)).not.toContain('已过期');
  });
  it('通用的专利和设计知识：页面归在通用里，两边都能查到', () => {
    mkdirSync(copy.path('common/records/patents'), { recursive: true });
    renameSync(copy.path(FAMILY), copy.path('common/records/patents/FAM-DEMO'));
    expect(errors()).toEqual([]);
    expect(pages().get(SOURCE)!.domainId).toBe('common');
    expect(bodyOf(SLOT)).toContain('US90000001');
  });
});
