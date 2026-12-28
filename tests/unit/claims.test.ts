import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { differences, parseClaimTree, readLibrary, readPatentPage } from '@mech-design/wiki-compiler';
import { DEMO, noSamples, REPO, SAMPLES } from '../library.ts';

const tree = (...texts: string[]) => parseClaimTree(texts.map((text, i) => ({ claim_no: i + 1, text })));
const brief = (...texts: string[]) => tree(...texts).claims.map((c) => `${c.kind} ${c.refers_to}`.trim());

describe('引用关系', () => {
  const cases: [name: string, texts: string[], expected: string[]][] = [
    ['英文', [
      'A hinge comprising two leaves and a pin.',
      'The hinge of claim 1, wherein the pin is hollow.',
      'The hinge according to any one of claims 1 to 2, wherein a bushing surrounds the pin.',
      'The hinge as claimed in claims 1, 2, or 3, wherein the leaves are flat.',
      'The hinge of one of the preceding claims, wherein the pin is steel.',
      'A door comprising the hinge of claim 1.',
      'A method for making a pin, comprising drilling.',
    ], ['independent', 'dependent 1', 'dependent 1,2', 'dependent 1,2,3', 'dependent 1,2,3,4', 'cross_reference 1', 'independent']],
    ['德文', [
      'Scharnier mit zwei Flügeln und einem Stift.',
      'Scharnier nach Anspruch 1, wobei der Stift hohl ist.',
      'Scharnier nach einem der Ansprüche 1 bis 2, wobei eine Buchse vorgesehen ist.',
      'Scharnier nach einem der voranstehenden Ansprüche, wobei der Stift aus Stahl ist.',
      'Tür mit einem Scharnier nach Anspruch 1.',
    ], ['independent', 'dependent 1', 'dependent 1,2', 'dependent 1,2,3', 'cross_reference 1']],
    ['简体中文', [
      '一种铰链，包括两个叶片和销轴。',
      '根据权利要求1所述的铰链，其中所述销轴为空心。',
      '如权利要求1至2中任一项所述的铰链，其中设有衬套。',
      '根据前述权利要求中任一项所述的铰链，其中所述叶片为平板。',
      '一种门，包括权利要求1所述的铰链。',
    ], ['independent', 'dependent 1', 'dependent 1,2', 'dependent 1,2,3', 'cross_reference 1']],
    ['繁体中文', [
      '一種鉸鏈，包括兩個葉片和銷軸。',
      '如申請專利範圍第1項所述之鉸鏈，其中該銷軸為空心。',
      '如請求項第1至2項所述之鉸鏈，其中設有襯套。',
      '如請求項１或請求項３之鉸鏈，其中該葉片為平板。',
    ], ['independent', 'dependent 1', 'dependent 1,2', 'dependent 1,3']],
    ['日文', [
      '二枚の羽根と軸とを備える蝶番。',
      '前記軸は中空である、請求項１に記載の蝶番。',
      '前記軸を囲むブッシュを備える、請求項１又は２に記載の蝶番。',
      '前記羽根は平板である、請求項１から３のいずれか１項に記載の蝶番。',
      '（削除）',
    ], ['independent', 'dependent 1', 'dependent 1,2', 'dependent 1,2,3', 'deleted']],
    ['韩文', [
      '두 개의 날개판과 핀을 포함하는 경첩.',
      '제1항에 있어서, 상기 핀은 중공인 경첩.',
      '제1항 내지 제2항 중 어느 한 항에 있어서, 부싱을 포함하는 경첩.',
      '삭제',
      '청구항 1에 있어서, 상기 날개판은 평판인 경첩.',
    ], ['independent', 'dependent 1', 'dependent 1,2', 'deleted', 'dependent 1']],
  ];
  it.each(cases)('%s', (_, texts, expected) => {
    expect(brief(...texts)).toEqual(expected);
    expect(tree(...texts).problems).toEqual([]);
  });

  it.each([
    ['A hinge comprising a pin.', 'The hinge of claim 1 as well as 3, wherein the pin is hollow.', '1,3'],
    ['Scharnier mit Stift.', 'Scharnier nach Anspruch 1 bzw. 3, wobei der Stift hohl ist.', '1,3'],
    ['Charnière comprenant une broche.', "Charnière selon l'une des revendications 1 à 3, dans laquelle la broche est creuse.", '1,2,3'],
    ['一种铰链，包括销轴。', '如权利要求1以及3所述的铰链，其中有衬套。', '1,3'],
    ['一种铰链，包括销轴。', '如权利要求1—3中的任意一项所述的铰链，其中有衬套。', '1,2,3'],
    ['一種鉸鏈，包括銷軸。', '如專利申請範圍第1項或第3項所述之鉸鏈，其中有襯套。', '1,3'],
    ['軸を備える蝶番。', '請求項１若しくは３に記載の蝶番。', '1,3'],
    ['軸を備える蝶番。', '請求項１並びに３に記載の蝶番。', '1,3'],
    ['軸を備える蝶番。', '請求項１・３に記載の蝶番。', '1,3'],
    ['軸を備える蝶番。', '請求項１−３のいずれか１項に記載の蝶番。', '1,2,3'],
    ['軸を備える蝶番。', '請求項１及至３に記載の蝶番。', '1,2,3'],
    ['軸を備える蝶番。', '請求の範囲第１項に記載の蝶番。', '1'],
    ['軸を備える蝶番。', '請求 項１に記載の蝶番。', '1'],
    ['핀을 포함하는 경첩.', '제1항부터 제3항까지 중 어느 한 항에 있어서, 핀을 포함하는 경첩.', '1,2,3'],
  ])('所引编号认全：%s %s', (first, text, refs) => {
    expect(brief(first, first, first, text)[3]).toBe(`dependent ${refs}`);
  });
  it('编号后面还有没认出的连接词和编号时转人工', () => {
    expect(brief('A hinge.', 'A hinge.', 'The hinge of claim 1 together with 2, wherein the pin is hollow.')[2]).toBe('to_confirm 1');
    expect(brief('一种铰链，包括销轴。', '一种铰链，包括衬套。', '如权利要求1外加2所述的铰链，其中有垫片。')[2]).toBe('to_confirm 1');
  });

  it.each([
    ['德文属格不混进名称', 'Scharnierplatte einer Türanordnung zum Halten.', 'Türanordnung mit der Scharnierplatte nach Anspruch 1.', 'cross_reference 1'],
    ['德文属格的普通从属项', 'Scharnierplatte einer Türanordnung zum Halten.', 'Scharnierplatte nach Anspruch 1, wobei sie flach ist.', 'dependent 1'],
    ['整机名称以零件名称结尾', 'Rad mit einer Nabe.', 'Fahrrad mit einem Rad nach Anspruch 1.', 'cross_reference 1'],
    ['两种组件的中心词相同', 'A pin assembly comprising a pin.', 'The hinge assembly comprising the pin assembly of claim 1.', 'to_confirm 1'],
    ['直接引用，但两种组件只有中心词相同', 'A pin assembly comprising a pin.', 'The hinge assembly according to claim 1, wherein the pin is hollow.', 'to_confirm 1'],
    ['中文“甲装置的加工装置”', '一种锁紧装置，包括销。', '如权利要求1所述的锁紧装置的加工装置，包括刀具。', 'to_confirm 1'],
    ['日文“备有甲装置的乙装置”', '軸を備える巻取り装置。', '請求項１に記載の巻取り装置を備えた釣り装置。', 'to_confirm 1'],
    ['A 开头但对象相同', 'A hinge with a pin.', 'A hinge according to claim 1, wherein the pin is hollow.', 'dependent 1'],
    ['“一种如权利要求”开头但对象相同', '一种铰链，包括销轴。', '一种如权利要求1所述的铰链，其中销轴空心。', 'dependent 1'],
    ['前序带 that 从句', 'A hinge that holds a door, comprising a pin.', 'The hinge according to claim 1, wherein the pin is hollow.', 'dependent 1'],
  ])('保护对象：%s', (_, first, text, expected) => {
    expect(brief(first, text)[1]).toBe(expected);
  });

  it('已删除的各种写法都不计入独立项；只有括号说明的转人工', () => {
    for (const text of ['（削　除）', '削除済み', '(previously canceled)', '(Cancelled).', '已删除', '【삭제】']) expect(brief('A hinge.', text)[1], text).toBe('deleted');
    expect(brief('A hinge.', '(see the corrected version)')[1]).toBe('to_confirm');
  });

  const unsure: [name: string, text: string, refs: string][] = [
    ['保护对象与所引权利要求不同', 'The bracket of claim 1, wherein the pin is hollow.', ' 1'],
    ['提到权利要求但句式不认识', 'The hinge as claimed above, wherein the pin is hollow.', ''],
    ['引用不存在的编号', 'The hinge of claim 9, wherein the pin is hollow.', ''],
    ['只引用自己', 'The hinge of claim 2, wherein the pin is hollow.', ''],
    ['引用后面的编号', 'The hinge of claim 3, wherein the pin is hollow.', ' 3'],
  ];
  it.each(unsure)('%s时转人工，不当作独立项', (_, text, refs) => {
    expect(brief('A hinge comprising a pin.', text, 'The hinge of claim 1, wherein the pin is steel.')[1]).toBe(`to_confirm${refs}`);
  });

  it('德文 beansprucht 指受力，不算引用；不写编号的 Hauptanspruch 转人工', () => {
    expect(brief('Scharnier, dessen Stift auf Biegung beansprucht wird.', 'Scharnier nach dem Hauptanspruch, wobei der Stift hohl ist.')).toEqual(['independent', 'to_confirm']);
  });

  it('日文、韩文的保护对象不同时不当作从属项，名称互相包含也不行', () => {
    expect(brief('軸を備える蝶番。', '請求項１に記載の蝶番を備える扉。')).toEqual(['independent', 'to_confirm 1']);
    expect(brief('溝を備える滑車。', '請求項１に記載の滑車を備える車。')).toEqual(['independent', 'to_confirm 1']);
    expect(brief('핀을 포함하는 경첩.', '제1항에 기재된 경첩을 포함하는 문.')).toEqual(['independent', 'to_confirm 1']);
  });

  it('缺号、不从 1 开始、重号和空白都报错', () => {
    const problems = (...numbers: number[]) => parseClaimTree(numbers.map((claim_no) => ({ claim_no, text: 'A hinge.' }))).problems;
    expect(problems(1, 2, 4)).toEqual(['缺少权利要求 3']);
    expect(problems(2)).toEqual(['缺少权利要求 1']);
    expect(problems(1, 1)).toEqual(['权利要求 1 重复']);
    expect(problems(0, 1)).toEqual(['权利要求编号 0 无效']);
    expect(parseClaimTree([{ claim_no: 1, text: ' ' }]).problems).toEqual(['权利要求 1 没有原文']);
  });

  it.each([['虚构知识库', DEMO], ...(noSamples ? [] : [['真实样板', SAMPLES]])])('%s重新解析，结果不变', (_, root) => {
    const texts = readLibrary(root).families.flatMap((f) => f.patents).map((p) => p.text);
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(parseClaimTree(t.claims), t.doc_id).toEqual({ claims: t.claims, problems: [] });
  });
});

interface Page { publication: string; count: number | string; claims: string; description: string }
const page = ({ publication, count, claims, description }: Page) => `<html><body>
  <dd itemprop="publicationNumber">${publication}</dd>
  <section itemprop="description"><h2>Description</h2><div itemprop="content" html>${description}</div></section>
  <section itemprop="claims"><h2>Claims (<span itemprop="count">${count}</span>)</h2><div itemprop="content" html>${claims}</div></section>
</body></html>`;
const claim = (n: number, text: string) => `<div class="claim"><div class="claim" num="0000${n}"><div class="claim-text">${text}</div></div></div>`;
const both = (original: string, translation: string) =>
  `<span class="notranslate"><span class="google-src-text">${original}</span> ${translation}</span>`;
const foreign = (n: number, content: string) => `<claim num="${n}"><claim-text>${content}</claim-text></claim>`;

const US: Page = {
  publication: 'US9000001B2',
  count: 2,
  claims: claim(1, '1. A hinge comprising:<div class="claim-text">a pin &amp; two leaves &lt;5&#xa0;mm.</div>') + claim(2, '2. The hinge of <claim-ref>claim 1</claim-ref>, wherein the pin is hollow.'),
  description: 'The pin is lubricated by an oil groove.',
};
const JP: Page = {
  publication: 'JP9000005B2',
  count: 2,
  claims: foreign(1, both('【請求項１】<br/>二枚の羽根と<span>軸</span>とを備える蝶番。', 'A hinge.')) + foreign(2, both('前記軸は中空である、請求項１に記載の蝶番。', 'The hinge of claim 1.')),
  description: both('軸は油溝によって潤滑される。', 'The pin is lubricated.'),
};
const read = (p: Page, publication = p.publication) => readPatentPage(page(p), 'DOC', publication);

describe('专利页', () => {
  it('取出全部权利要求，还原转义字符，去掉编号', () => {
    const { text, problems } = read(US);
    expect(problems).toEqual([]);
    expect(text.claims.map((c) => [c.claim_no, c.kind, c.text])).toEqual([
      [1, 'independent', 'A hinge comprising: a pin & two leaves <5 mm.'],
      [2, 'dependent', 'The hinge of claim 1 , wherein the pin is hollow.'],
    ]);
  });
  it('有译文的页面只取原文，原文里的嵌套标签不会截断文字', () => {
    const { text, problems } = read(JP);
    expect(problems).toEqual([]);
    expect(text.claims.map((c) => [c.kind, c.text])).toEqual([
      ['independent', '二枚の羽根と 軸 とを備える蝶番。'],
      ['dependent', '前記軸は中空である、請求項１に記載の蝶番。'],
    ]);
    expect(text.description).toBe('軸は油溝によって潤滑される。');
  });

  const broken: [name: string, page: Page, message: string, publication?: string][] = [
    ['条数与原件写明的不符', { ...US, count: 3 }, '原件写明 3 条权利要求，实际取到 2 条'],
    ['原件没写条数', { ...US, count: '' }, '原件没有写明权利要求条数'],
    ['中间缺一条', { ...US, claims: claim(1, 'A hinge.') + claim(3, 'The hinge of claim 1.') }, '缺少权利要求 2'],
    ['同一编号出现两次', { ...US, claims: claim(1, 'A hinge.') + claim(1, 'A door.') }, '权利要求 1 重复'],
    ['没有权利要求', { ...US, count: 0, claims: '' }, '原件里没有权利要求'],
    ['拿错文件', US, '原件是 US9000001B2，不是 US9000009B2', 'US9000009B2'],
    ['整页都是译文', { ...US, publication: 'CN900000001B' }, '权利要求不像中文'],
    ['有一条只有译文', { ...JP, claims: foreign(1, both('二枚の羽根と軸とを備える蝶番。', 'A hinge.')) + foreign(2, '<span class="notranslate">The hinge of claim 1.</span>') }, '权利要求 2 只有译文'],
    ['有一段没标明是不是原文', { ...JP, claims: foreign(1, `${both('二枚の羽根と軸とを備える蝶番。', 'A hinge.')} 追加の文`) + foreign(2, both('請求項１に記載の蝶番。', 'The hinge of claim 1.')) }, '权利要求 1 有一部分没有原文'],
    ['权利要求的一段只有译文', { ...JP, claims: foreign(1, `${both('二枚の羽根と軸とを備える蝶番。', 'A hinge.')} <span class="notranslate">Extra text.</span>`) + foreign(2, both('請求項１に記載の蝶番。', 'The hinge of claim 1.')) }, '权利要求 1 有一部分没有原文'],
    ['说明书的一段只有译文', { ...JP, description: `${JP.description}<span class="notranslate">Extra text.</span>` }, '说明书有一部分没有原文'],
    ['没标明是原文的数字', { ...JP, claims: foreign(1, '<span class="google-src-text">軸の直径は</span>0.05<span class="google-src-text">ｍｍである蝶番。</span>') + foreign(2, both('請求項１に記載の蝶番。', 'The hinge of claim 1.')) }, '权利要求 1 有一部分没有原文'],
    ['第一条之前还有正文', { ...US, claims: `<div>1. A hinge comprising a pin</div>${US.claims}` }, '第一条权利要求之前还有文字'],
    ['公式是图片', { ...US, count: 1, claims: claim(1, 'A pin whose diameter satisfies <img src="f.png">.') }, '权利要求 1 有内容是图片'],
    ['中文里混入一条英文译文', { ...US, publication: 'CN900000001B', claims: claim(1, '一种铰链，包括两个叶片和销轴，所述销轴为空心。') + claim(2, 'The hinge of claim 1.'), description: '所述销轴设有润滑槽。' }, '权利要求 2 不像中文'],
    ['很短的英文译文冒充德文', { ...US, publication: 'DE900000001B3', count: 1, claims: claim(1, 'A hinge comprising two leaves and a pin.'), description: 'Der Stift ist hohl.' }, '权利要求像是英文译本'],
    ['欧洲专利的德文里混入一条英文译文', { ...US, publication: 'EP9000001B1', claims: claim(1, 'Scharnier mit zwei Flügeln und einem Stift, wobei der Stift hohl ist.') + claim(2, 'The hinge of claim 1.'), description: 'Der Stift ist hohl.' }, '权利要求 2 像是英文译本'],
    ['没有说明书', { ...US, description: '' }, '原件里没有说明书'],
  ];
  it.each(broken)('%s时报错', (_, p, message, publication) => {
    expect(read(p, publication).problems.join('\n')).toContain(message);
  });

  it('权利要求前的标题不算正文；开头的小数不当作编号删掉', () => {
    expect(read({ ...US, claims: `<claim-statement>What is claimed is:</claim-statement>${US.claims}` }).problems).toEqual([]);
    const { text, problems } = read({ ...US, count: 1, claims: claim(1, '1.5 mm pin.') });
    expect([problems, text.claims[0]!.text]).toEqual([[], '1.5 mm pin.']);
  });

  it('列出与已有文件的不同', () => {
    const { text } = read(US);
    expect(differences(text, text)).toEqual([]);
    const changed = structuredClone(text);
    changed.claims[1]!.kind = 'independent';
    changed.claims[1]!.refers_to = [];
    expect(differences(changed, text)).toEqual(['权利要求 2 记为 independent []，按原件应为 dependent [1]']);
    changed.claims.pop();
    expect(differences(changed, text)).toEqual(['权利要求 1 条，原件 2 条', '已有文件没有权利要求 2']);
    const renumbered = structuredClone(text);
    renumbered.claims[1]!.claim_no = 3;
    expect(differences(renumbered, text)).toEqual(['已有文件没有权利要求 2', '原件没有权利要求 3']);
  });
});

describe('pnpm patents:parse', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mech-claims-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const run = (p: Page, ...options: string[]) => {
    writeFileSync(join(dir, 'page.html'), page(p));
    const { status, stdout } = spawnSync('node', [join(REPO, 'packages/wiki-compiler/src/parse-cli.ts'), join(dir, 'page.html'), p.publication, join(dir, 'DOC.text.json'), ...options], { encoding: 'utf8' });
    return { status, stdout };
  };
  it('写入后再核对一致；原件条数不符时报错，且不覆盖已有文件', () => {
    expect(run(US).stdout).toContain('不存在');
    expect(run(US, '--write').status).toBe(0);
    expect(run(US)).toMatchObject({ status: 0, stdout: expect.stringContaining('一致') });
    const before = readFileSync(join(dir, 'DOC.text.json'), 'utf8');
    expect(run({ ...US, count: 3 }, '--write')).toMatchObject({ status: 1, stdout: expect.stringContaining('原件写明 3 条') });
    expect(readFileSync(join(dir, 'DOC.text.json'), 'utf8')).toBe(before);
  });
  it('不覆盖另一件专利的文件，也不覆盖读不出来的文件', () => {
    run(US, '--write');
    const before = readFileSync(join(dir, 'DOC.text.json'), 'utf8');
    expect(run({ ...US, publication: 'US9000002B2' }, '--write')).toMatchObject({ status: 1, stdout: expect.stringContaining('没有覆盖') });
    expect(readFileSync(join(dir, 'DOC.text.json'), 'utf8')).toBe(before);
    writeFileSync(join(dir, 'DOC.text.json'), '{');
    expect(run(US, '--write')).toMatchObject({ status: 1, stdout: expect.stringContaining('读不出来') });
    expect(readFileSync(join(dir, 'DOC.text.json'), 'utf8')).toBe('{');
  });
});
