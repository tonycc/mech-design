import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLibrary, expandRights, inspectPages, readHeader, readLibrary, renderPages, stalePages, withPages, writePages } from '@mech-design/wiki-compiler';
import { write } from '../../packages/wiki-compiler/src/family-records.ts';
import { textHash } from '@mech-design/shared';
import { Copy, DEMO, DOMAIN, FAMILY } from '../library.ts';

let copy: Copy;
beforeEach(() => { copy = new Copy(); });
afterEach(() => copy.dispose());

const BASICS = `${DOMAIN}/records/knowledge/basics.yaml`;
const STRUCTURES = `${DOMAIN}/records/knowledge/structures.yaml`;
const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const COVERAGE = `${DOMAIN}/records/coverage.yaml`;
const US = `${FAMILY}/US90000001.yaml`;
const [STATUS, SLOT, SOURCE] = [`${DOMAIN}/wiki/legal_status.md`, `${DOMAIN}/wiki/components/销轴连接.md`, `${DOMAIN}/wiki/sources/FAM-DEMO.md`];
const text = (file: string) => readFileSync(copy.path(file), 'utf8');
const stale = () => stalePages(readLibrary(copy.root)).map((p) => p.where).sort();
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

it('虚构品类里保存的页面与现在生成的逐字相同', () => {
  expect([stalePages(readLibrary(DEMO)), errors()]).toEqual([[], []]);
  expect(inspectPages(readLibrary(DEMO)).map((p) => p.slug).sort()).toEqual(['slot/demo-hinge/pin_joint', 'source/FAM-DEMO', 'status/demo-hinge']);
});
it('没有变化时一个文件也不写，重新生成逐字相同', () => {
  const before = [STATUS, SLOT, SOURCE].map(text);
  expect(writePages(copy.root)).toBe(0);
  copy.remove(`${DOMAIN}/wiki`);
  expect(stale()).toEqual([SLOT, STATUS, SOURCE].sort());
  expect(writePages(copy.root)).toBe(3);
  expect([STATUS, SLOT, SOURCE].map(text)).toEqual(before);
});

describe('过期', () => {
  it.each<[string, () => void, string[]]>([
    ['专利的法律状态', () => copy.edit(US, (d) => { d.rights[0].note = '新的备注'; }), [STATUS, SLOT, SOURCE]],
    ['权利要求要件', () => copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '新的译述'; }), [STATUS, SLOT, SOURCE]],
    ['引用了它的设计知识', () => swap(BASICS, '销轴磨损后页板下垂', '页板下垂'), [SLOT, SOURCE]],
    ['结构方案', () => copy.edit(STRUCTURES, (d) => { d.knowledge[0].conditions = '新的条件'; }), [SLOT]],
    ['用语的名称', () => swap('common/structure_terms.yaml', '带锥度的销轴端部', '锥形的销轴端部'), [SLOT, SOURCE]],
    ['品类的名称', () => copy.edit(SCHEMA, (d) => { d.name = '合页改名'; }), [STATUS, SLOT, SOURCE]],
    ['采集记录', () => copy.edit(COVERAGE, (d) => { (d.coverage ?? d)[0].query = '新的检索式'; }), [STATUS, SLOT]],
    ['手工改页面', () => copy.write(SLOT, `${text(SLOT)}手工加的一行\n`), [SLOT]],
    ['头部被改坏', () => copy.write(SLOT, '# 自己写的\n'), [SLOT]],
    ['缺失', () => copy.remove(SOURCE), [SOURCE]],
  ])('%s', (_name, change, pages) => {
    change();
    expect([errors(), stale()]).toEqual([[], [...pages].sort()]);
    copy.pages();
    expect(stale()).toEqual([]);
  });
  it('只引用它的页面过期，别的家族和部位不受影响', () => {
    addFamily();
    copy.pages();
    expect([errors(), stale()]).toEqual([[], []]);
    copy.edit(`${OTHER}/US90000009.yaml`, (d) => { d.rights[0].note = '新的备注'; });
    expect(stale()).toEqual([STATUS, `${DOMAIN}/wiki/components/限位.md`, `${DOMAIN}/wiki/sources/FAM-OTHER.md`].sort());
    expect(stalePages(readLibrary(copy.root))[0]!.stale).toBe('记录已变：US90000009');
  });
  it('新增和移除家族、部位改名', () => {
    addFamily();
    const page = `${DOMAIN}/wiki/sources/FAM-OTHER.md`;
    expect(stale()).toEqual([STATUS, `${DOMAIN}/wiki/components/限位.md`, page].sort());
    copy.pages();
    copy.edit(SCHEMA, (d) => { d.component_slots[1].name = '限位块'; });
    expect(stale()).toEqual([STATUS, `${DOMAIN}/wiki/components/限位.md`, `${DOMAIN}/wiki/components/限位块.md`, page].sort());
    copy.pages();
    expect([existsSync(copy.path(`${DOMAIN}/wiki/components/限位.md`)), existsSync(copy.path(`${DOMAIN}/wiki/components/限位块.md`))]).toEqual([false, true]);
    copy.remove(OTHER);
    expect(stale()).toContain(page);
    copy.pages();
    expect([existsSync(copy.path(page)), stale()]).toEqual([false, []]);
  });
  it('新增一条设计知识', () => {
    copy.edit(BASICS, (d) => { d.knowledge.push({ ...d.knowledge[1], record_id: 'DK-DEMO-009' }); });
    expect(stale()).toEqual([SLOT, SOURCE].sort());
  });
  it('不影响内容的改动不算：注释、键的先后、同义词、原件路径', () => {
    copy.write(BASICS, `# 说明\n${text(BASICS)}`);
    copy.edit(US, (d) => { const { doc_id, ...rest } = structuredClone(d); for (const k of Object.keys(d)) delete d[k]; Object.assign(d, rest, { doc_id }); });
    copy.edit('common/structure_terms.yaml', (d) => { (d.structure_terms ?? d)[0].synonyms.push('另一种说法'); });
    expect([errors(), stale()]).toEqual([[], []]);
  });
});

describe('wiki/ 里的文件', () => {
  it('不是程序生成的文件报错，不会被重新生成删掉', () => {
    copy.write(`${DOMAIN}/wiki/notes.md`, '# 自己写的\n');
    expect(errors()).toEqual([expect.stringContaining('不会被读取')]);
    expect(writePages(copy.root)).toBe(0);
    expect(existsSync(copy.path(`${DOMAIN}/wiki/notes.md`))).toBe(true);
  });
  it('名称不认识的目录和文件报错；放附图的 assets/ 可以有', () => {
    mkdirSync(copy.path(`${DOMAIN}/wiki/assets`));
    writeFileSync(copy.path(`${DOMAIN}/wiki/assets/a.png`), '');
    expect(errors()).toEqual([]);
    mkdirSync(copy.path(`${DOMAIN}/wiki/other`));
    copy.write(`${DOMAIN}/wiki/components/a.txt`, '');
    expect(errors()).toHaveLength(2);
  });
  it('部位名称不能作文件名，或与别的部位的编号相同的，改用编号', () => {
    copy.edit(SCHEMA, (d) => { d.component_slots.push({ id: 'a1', name: '轴/孔' }, { id: 'a2', name: 'Pin' }, { id: 'a3', name: 'A4' }, { id: 'a4', name: '页板' }); });
    expect(readdirSync(copy.pages().path(`${DOMAIN}/wiki/components`)).sort()).toEqual(['Pin.md', 'a1.md', 'a3.md', '页板.md', '销轴连接.md'].sort());
    expect(stale()).toEqual([]);
  });
});

it('两个部位的名称只差大小写时报错', () => {
  copy.edit(SCHEMA, (d) => { d.component_slots.push({ id: 'a2', name: 'Pin' }, { id: 'a3', name: 'PIN' }); });
  expect(errors()).toEqual(['功能部位的名称“PIN”与“Pin”只差大小写或写法，请区分开']);
});
it('部位名称只改大小写：重新生成一次就好，只留新文件；程序改动时也一样', () => {
  const names = () => readdirSync(copy.path(`${DOMAIN}/wiki/components`)).sort();
  copy.edit(SCHEMA, (d) => { d.component_slots.push({ id: 'ring', name: 'O 形圈' }); }).pages();
  copy.edit(SCHEMA, (d) => { d.component_slots[1].name = 'o 形圈'; });
  expect(writePages(copy.root)).toBeGreaterThan(0);
  expect([names(), stale()]).toEqual([['o 形圈.md', '销轴连接.md'], []]);
  const changes = withPages(copy.root, new Map([[SCHEMA, text(SCHEMA).replace('o 形圈', 'O 形圈')]]));
  write(copy.root, changes);
  expect([names(), stale()]).toEqual([['O 形圈.md', '销轴连接.md'], []]);
});

describe('内容', () => {
  const bodyOf = (where: string) => renderPages(readLibrary(copy.root)).get(where)!.content;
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
    expect(bodyOf(`${DOMAIN}/wiki/components/空部位.md`)).toMatch(/不代表没有风险[^]*没有列出的国家都未覆盖[^]*还没有录入结构方案[^]*库里没有查到专利，不代表没有风险/);
  });
  it('要件引文逐字照录，记录编号写在头部', () => {
    const { independent_claims } = readLibrary(copy.root).families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!.record;
    for (const e of independent_claims.flatMap((c) => c.elements)) expect(bodyOf(SOURCE)).toContain(`> ${e.source_clause_quote}`);
    expect(Object.keys(readHeader(bodyOf(SOURCE))!.records)).toEqual(expect.arrayContaining(['FAM-DEMO', 'US90000001', 'DK-DEMO-002']));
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
  it('通用的专利和设计知识：页面放在 common/，两边都能查到', () => {
    mkdirSync(copy.path('common/records/patents'), { recursive: true });
    renameSync(copy.path(FAMILY), copy.path('common/records/patents/FAM-DEMO'));
    expect(errors()).toEqual([]);
    copy.pages();
    expect([existsSync(copy.path(SOURCE)), existsSync(copy.path('common/wiki/sources/FAM-DEMO.md')), stale()]).toEqual([false, true, []]);
    expect(text(SLOT)).toContain('](<../../../../common/wiki/sources/FAM-DEMO.md>)');
  });
});

it('程序改记录时只带上受影响的页面，人改文件造成的过期不会被盖掉', () => {
  addFamily();
  copy.pages();
  swap(US, 'total_claims_count: 5', 'total_claims_count: 5 # 说明');
  copy.edit(US, (d) => { d.rights[0].note = '人改的'; });
  const mine = stale();
  expect(mine).toContain(SOURCE);
  const file = `${OTHER}/US90000009.yaml`;
  const all = withPages(copy.root, new Map([[file, text(file).replace(/feature: .*/, 'feature: 新的译述')]]));
  expect([...all.keys()]).toEqual(expect.arrayContaining([file, `${DOMAIN}/wiki/sources/FAM-OTHER.md`, `${DOMAIN}/wiki/components/限位.md`]));
  expect([all.has(SOURCE), all.has(SLOT)]).toEqual([false, false]);
});
it('受影响的页面被人手工改过：保留原文件，仍为过期；缺失的补上', () => {
  const mine = `${text(SLOT)}手工加的一行\n`;
  copy.write(SLOT, mine).remove(STATUS);
  const all = withPages(copy.root, new Map([[US, text(US).replace('feature: "两片页板"', 'feature: "新的译述"')]]));
  expect([...all.keys()].sort()).toEqual([STATUS, SOURCE, US].sort());
  write(copy.root, all);
  expect([text(SLOT), stale()]).toEqual([mine, [SLOT]]);
  copy.pages();
  expect([text(SLOT).includes('手工加的一行'), text(SLOT).includes('US90000001'), stale()]).toEqual([false, true, []]);
});
