import { cpSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLibrary, expandRights, readLibrary, renderPages, type WikiPage } from '@mech-design/wiki-compiler';
import { textHash } from '@mech-design/shared';
import { Copy, FAMILY } from '../library.ts';

let copy: Copy;
beforeEach(() => { copy = new Copy(); });
afterEach(() => copy.dispose());

const BASICS = `records/knowledge/basics.yaml`;
const STRUCTURES = `records/knowledge/structures.yaml`;
const SCHEMA = `vocabulary.yaml`;
const US = `${FAMILY}/US90000001.yaml`;
const [STATUS, TAPERED, PRESSED, LOOSE, SOURCE] = ['status', 'structure/ST-DEMO-001', 'structure/ST-DEMO-002', 'structure/ST-DEMO-003', 'source/FAM-DEMO'] as const;
const STRUCTURE_PAGES = [TAPERED, PRESSED, LOOSE];
const ALL = [STATUS, ...STRUCTURE_PAGES, SOURCE];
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
const OTHER = `records/patents/FAM-OTHER`;
/** 另加一个家族，用的是别的用语 */
function addFamily() {
  cpSync(copy.path(FAMILY), copy.path(OTHER), { recursive: true });
  for (const f of readdirSync(copy.path(OTHER))) if (!/^(family|US90000001)/.test(f)) copy.remove(`${OTHER}/${f}`);
  renameSync(copy.path(`${OTHER}/US90000001.yaml`), copy.path(`${OTHER}/US90000009.yaml`));
  renameSync(copy.path(`${OTHER}/US90000001.text.json`), copy.path(`${OTHER}/US90000009.text.json`));
  copy.edit(`${OTHER}/family.yaml`, (d) => { Object.assign(d, { family_id: 'FAM-OTHER', title: '另一个家族' }); d.members = d.members.filter((m: any) => (m.doc_id ?? m) === 'US90000001').map((m: any) => (typeof m === 'string' ? 'US90000009' : { ...m, doc_id: 'US90000009' })); });
  copy.write(`${OTHER}/US90000009.yaml`, text(`${OTHER}/US90000009.yaml`).replaceAll('US90000001', 'US90000009').replaceAll('US9000001B2', 'US9000009B2').replaceAll('US20900000001A1', 'US20900000009A1').replaceAll('FAM-DEMO', 'FAM-OTHER').replace(/structure_terms:\n(\s+- \w+\n)+/g, 'structure_terms: [leaf_stop]\n').replace(/structure_terms: \[[^\]]*\]/g, 'structure_terms: [leaf_stop]'));
  copy.write(`${OTHER}/US90000009.text.json`, text(`${OTHER}/US90000009.text.json`).replaceAll('US90000001', 'US90000009').replaceAll('US9000001B2', 'US9000009B2'));
  copy.edit(SCHEMA, (d) => { d.structure_terms.push({ id: 'leaf_stop', kind: '零件', name: '限位块', key: true }); });
}

it('全库一页各国法律状态，每种结构和每个家族各一页；同样的记录写出的页面相同', () => {
  const before = pages();
  expect([[...before.keys()].sort(), errors()]).toEqual([[...ALL].sort(), []]);
  expect(changed(before)).toEqual([]);
});

describe('记录改了，哪些页面跟着变', () => {
  it.each<[string, () => void, string[]]>([
    ['专利的法律状态', () => copy.edit(US, (d) => { d.rights[0].note = '新的备注'; }), ALL],
    ['权利要求技术特征', () => copy.edit(US, (d) => { d.independent_claims[0].elements[0].feature = '新的译述'; }), ALL],
    ['引用了它的设计知识', () => swap(BASICS, '销轴磨损后页板下垂', '页板下垂'), [...STRUCTURE_PAGES, SOURCE]],
    ['结构方案', () => copy.edit(STRUCTURES, (d) => { d.knowledge[0].conditions = '新的条件'; }), [TAPERED]],
    ['用语的名称', () => swap('vocabulary.yaml', '带锥度的销轴端部', '锥形的销轴端部'), [...STRUCTURE_PAGES, SOURCE]],
    ['新增一条设计知识', () => copy.edit(BASICS, (d) => { d.knowledge.push({ ...d.knowledge[1], record_id: 'DK-DEMO-009' }); }), [SOURCE]],
  ])('%s', (_name, change, expected) => {
    const before = pages();
    change();
    expect([errors(), changed(before)]).toEqual([[], [...expected].sort()]);
  });
  it('新增、移除一个没有共同用语的家族：它自己的页面增减，各国法律状态和各结构写明的件数跟着变', () => {
    const before = pages();
    addFamily();
    expect([errors(), changed(before)]).toEqual([[], [STATUS, ...STRUCTURE_PAGES, 'source/FAM-OTHER'].sort()]);
    expect(bodyOf(TAPERED)).toContain('另有 1 个家族、1 件专利与这种结构没有共同用语，没有逐件列出');
    expect(bodyOf(TAPERED)).toContain('没有共同用语不代表没有风险');
    expect(bodyOf(TAPERED)).not.toContain('US9000009B2');
    expect(bodyOf(STATUS)).toContain('US9000009B2');
    copy.remove(OTHER);
    expect([...pages().keys()].sort()).toEqual([...before.keys()].sort());
  });
  it('没有拆解的没有比对过，不算没有共同用语，照样逐件列出', () => {
    addFamily();
    copy.edit(`${OTHER}/US90000009.yaml`, (d) => { d.parse_state = 'not_split'; d.independent_claims = []; });
    expect(bodyOf(TAPERED)).toMatch(/US9000009B2 \[US90000009\] \| 看原文 \| 未拆解，没有参与比对/);
    expect(bodyOf(TAPERED)).not.toContain('没有逐件列出');
  });
  it('不影响内容的改动不算：注释、键的先后、同义词', () => {
    const before = pages();
    copy.write(BASICS, `# 说明\n${text(BASICS)}`);
    copy.edit(US, (d) => { const { doc_id, ...rest } = structuredClone(d); for (const k of Object.keys(d)) delete d[k]; Object.assign(d, rest, { doc_id }); });
    copy.edit('vocabulary.yaml', (d) => { (d.structure_terms ?? d)[0].synonyms.push('另一种说法'); });
    expect([errors(), changed(before)]).toEqual([[], []]);
  });
});

describe('内容', () => {
  it('点名的每个国家都列出结果；结果相同的国家合成一列，每个国家都写明', () => {
    const patent = readLibrary(copy.root).families[0]!.patents.find((p) => p.record.doc_id === 'US90000001')!;
    copy.edit(US, (d) => { d.rights.push({ ...d.rights[0], countries: ['JP'] }, { ...d.rights[0], countries: ['TW'] }); });
    const head = bodyOf(TAPERED).split('\n').find((l) => l.startsWith('| 结构 |'))!;
    for (const { country } of expandRights(patent.record)) expect(head).toMatch(new RegExp(`\\b${country}\\b`));
    expect(head).toMatch(/\bJP、KR、TW\b/);
    expect(bodyOf(STATUS)).toMatch(/\| 专利 \| 家族 \|.*JP、TW/);
  });
  it('如实写明未拆解；0 件不写成没有风险', () => {
    expect(bodyOf(SOURCE)).toMatch(/未拆解，没有参与比对/);
    for (const slug of [STATUS, TAPERED]) expect(bodyOf(slug)).toContain('查出 0 件只表示库里没有，不代表没有风险');
    const empty = renderPages({ ...readLibrary(copy.root), families: [] }).find((p) => p.slug === STATUS)!;
    expect(empty.body).toContain('库里没有查到专利，不代表没有风险');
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
        record_id: 'DK-DEMO-009', kind: 'failure_mode', statement: '销轴磨损', severity: null, required_measure: '开油槽', symptom_tags: ['leaf_sagging'], conditions: '虚构示例', credibility: '专利披露，无实测数据', reviewed_by: null,
        sources: ['US90000001#description'], source_quotes: [{ source: 'US90000001#description', text: QUOTE }, { source: 'US90000001#description', text: QUOTE, measure: true }], source_basis: { texts: { 'US90000001#description': hash } },
      });
    });
    add(textHash(QUOTE));
    expect(errors()).toEqual([]);
    const fresh = bodyOf(SOURCE);
    for (const body of [fresh]) {
      expect(body.split(`  - 引文 [US90000001#description]：\n\n    > ${QUOTE}\n`)).toHaveLength(2);
      expect(body).toMatch(/\*\* 销轴磨损 \[DK-DEMO-009\]\n  - (?!来源已变)/);
      expect(body).not.toContain(textHash(QUOTE));
    }
    add('000000000000');
    expect(bodyOf(SOURCE)).toBe(fresh);
    copy.edit(`${FAMILY}/US90000001.text.json`, (d) => { d.description = 'Other words.'; });
    expect(bodyOf(SOURCE)).toMatch(/\*\* 销轴磨损 \[DK-DEMO-009\]\n  - 来源已变\n/);
    expect(bodyOf(SOURCE)).toContain(`> ${QUOTE}`);
  });
});
