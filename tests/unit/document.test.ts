import { expect, it } from 'vitest';
import { callModel } from '@mech-design/server';
import { METHODS } from '@mech-design/shared';
import { type AuditContext, auditConclusion, type Checked, eachPdfImage, isRepeat, locate, readClaimed, readDocument, readPdfPages, reasonsOf, splitBatch, toDraft, toRecord, whereOf } from '@mech-design/wiki-compiler';
import { buildTestPdf, scanned } from '../pdf.ts';

const LONG = 'The pin wear limit is 0.2 mm under dry running.\n'.repeat(8);

it('逐页判断：文字页、扫描页、空白页、只有页码的扫描页，画不出来的图片不当作空白', async () => {
  const page = await scanned(LONG);
  const broken = { ...page, filter: 'JPXDecode', image: Buffer.alloc(400) };
  const pages = await readPdfPages(buildTestPdf([LONG, page, '', await scanned(LONG, 'Page 4'), broken, 'short text']));
  expect(pages.map((p) => p.kind)).toEqual(['text', 'scan', 'blank', 'scan', 'broken', 'text']);
}, 30_000);

it('扫描页转成 JPEG，画出来的不是空白', async () => {
  const pdf = buildTestPdf(['text', await scanned(LONG)]);
  const got: number[] = [];
  await eachPdfImage(pdf, [2], async (no, jpeg) => {
    got.push(no);
    expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    // 同样大小的白页只有二三十 KB
    expect(jpeg.length).toBeGreaterThan(60_000);
  });
  expect(got).toEqual([2]);
}, 30_000);

it('三种接口各用自己的图片格式；没有图片时正文仍是一句话', async () => {
  const sent: any[] = [];
  const reply = { openai: { choices: [{ finish_reason: 'stop', message: { content: 'x' } }] }, anthropic: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'x' }] }, gemini: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'x' }] } }] } };
  const images = [{ type: 'image/jpeg' as const, data: 'QUJD' }];
  for (const api of ['openai', 'anthropic', 'gemini'] as const) {
    const fetch = (async (_: unknown, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return Response.json(reply[api]); }) as typeof globalThis.fetch;
    await callModel({ api, url: 'https://x.test', model: 'm', key: null }, { prompt: 'p', images }, { fetch });
    await callModel({ api, url: 'https://x.test', model: 'm', key: null }, { prompt: 'p' }, { fetch });
  }
  expect(sent[0].messages[0].content).toEqual([{ type: 'text', text: 'p' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }]);
  expect(sent[2].messages[0].content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }, { type: 'text', text: 'p' }]);
  expect(sent[4].contents[0].parts).toEqual([{ text: 'p' }, { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } }]);
  expect([sent[1].messages[0].content, sent[3].messages[0].content, sent[5].contents[0].parts]).toEqual(['p', 'p', [{ text: 'p' }]]);
});

it('HTML 按章节定位，同名的分开，没有章节的写第几段；相邻两格和上标的数字不连在一起', async () => {
  const html = '<p>Intro line.</p><h2>2 #Wear</h2><p>First wear note.</p><table><tr><td>5</td><td>10</td></tr></table><h2>2 #Wear</h2><p>Second: 10<sup>5</sup> cycles.</p>';
  const pages = await readDocument('html', Buffer.from(html));
  const where = (quote: string) => { const p = pages.find((x) => locate(x.text, quote))!; return whereOf('html', p, locate(p.text, quote)!); };
  expect(where('Intro line.')).toBe('第 1 段');
  expect(where('First wear note.')).toBe('“2 ＃Wear”一节');
  expect(where('Second')).toBe('“2 ＃Wear（第 2 处）”一节');
  const text = pages.map((p) => p.text).join('\n');
  expect(text).toMatch(/5 10/);
  expect(text).toContain('10^5');
});

it('TXT 按原文件的行号定位，长文切开后行号不变', async () => {
  const lines = Array.from({ length: 300 }, (_, i) => (i % 3 ? `Line number ${i + 1} of the note.` : ''));
  const pages = await readDocument('txt', Buffer.from(lines.join('\r\n')));
  expect(pages.length).toBeGreaterThan(1);
  const p = pages.find((x) => x.text.includes('Line number 239 of'))!;
  expect(whereOf('txt', p, locate(p.text, 'Line number 239 of the note.')!)).toBe('第 239 行');
  expect(whereOf('txt', p, locate(p.text, 'Line number 239 of the note. Line number 240 of')!)).toBe('第 239–240 行');
});

const PAGES = [
  'Pin wear limit is 0.2 mm under dry running at 60 rpm.\nBushing limit is 5 under load.\nThe friction coefficient is 0.12 in air.\nPreload is 3 ksi.\nGap from 0.1 to 0.3 mm.',
  'Leaf sagging occurs when the pin wears by 0.4 mm. Replace the pin.\nThis is a long sentence that keeps going for quite a while so that copying it is noticeable.',
];
const ctx: AuditContext = {
  format: 'pdf', kind: 'handbook', refId: 'REF-001', domain: 'demo-hinge', slots: [{ id: 'pin_joint', name: '销轴连接' }], symptoms: [{ id: 'leaf_sagging', name: '页板下垂' }],
  pages: new Map(PAGES.map((text, i) => [i + 1, { no: i + 1, heading: null, firstLine: null, text, scanned: i === 1 }])),
};
const good = { kind: 'baseline', statement: '销轴磨损不超过 0.2 mm', conditions: '干摩擦，60 rpm', metric: '销轴磨损限值', value: 0.2, unit: 'mm', slots: ['pin_joint'], quotes: [{ page: 1, text: 'Pin wear limit is 0.2  mm' }] };
const audit = (change: object = {}) => auditConclusion(readClaimed({ ...good, ...change }, 'en'), ctx);
const why = (change: object) => { const { problems, final } = audit(change); return { problems: problems.join('；'), final: final.join('；') }; };

it('合格的结论：引文换成原文，来源写页码，可信程度按资料类型写', () => {
  const c = audit();
  expect([c.problems, c.final]).toEqual([[], []]);
  expect(c.quotes).toEqual([{ page: 1, where: '第 1 页', text: 'Pin wear limit is 0.2 mm' }]);
  expect(toRecord('DK-MAN-001', c.record)).toMatchObject({ sources: ['REF-001#第 1 页'], reviewed_by: null, credibility: '手册所述，未经实测验证；由大模型提炼' });
  expect(audit({ conditions: '' }).record.conditions).toMatch(/^UNKNOWN/);
  // 只换写法，不换算
  expect(why({ statement: '摩擦系数为 0.12', metric: '摩擦系数', value: 0.12, unit: '1', conditions: '', quotes: [{ page: 1, text: 'The friction coefficient is 0.12 in air' }] })).toEqual({ problems: '', final: '' });
});

it.each([
  ['引文不在所标的页', { quotes: [{ page: 2, text: 'Pin wear limit is 0.2 mm' }] }, '引文不在所标的第 2 页，而在第 1 页'],
  ['引文不是原文', { quotes: [{ page: 1, text: 'Pin wear must stay below 0.2 mm' }] }, '引文在所标的第 1 页找不到'],
  ['没有来源', { quotes: [] }, '没有来源'],
  ['没有页码', { quotes: [{ text: 'Pin wear limit is 0.2 mm' }] }, '没有写明页码'],
  ['数值不在引文里', { value: 0.3, statement: '销轴磨损不超过 0.3 mm' }, '数值 0.3 mm 不在引文里'],
  ['单位与引文不同', { unit: 'um', statement: '销轴磨损不超过 0.2 um' }, '引文里没有 0.2 um'],
  ['单位漏填', { unit: '' }, '单位漏填了'],
  ['把有单位的说成没有量纲', { unit: '1' }, '不是没有单位'],
  ['结论与数值矛盾', { statement: '销轴磨损不超过 0.5 mm' }, '与数值 0.2 mm 不一致'],
  ['不填数值，结论里的数是编的', { metric: null, value: null, unit: null, statement: '销轴磨损不超过 0.7 mm' }, '0.7 mm 不在引文里'],
  ['结论里漏了单位', { metric: null, value: null, unit: null, statement: '销轴磨损不超过 0.2' }, '漏了单位'],
  ['适用条件里的数是编的', { conditions: '转速 90 rpm' }, '90 rpm 不在这一页'],
  ['照抄原文', { metric: null, value: null, unit: null, conditions: '', statement: '说明：This is a long sentence that keeps going for quite a while', quotes: [{ page: 2, text: 'This is a long sentence that keeps going for quite a while so that' }] }, '照抄了原文'],
  ['部位不在清单里', { slots: ['frame'] }, '没有部位 frame'],
  ['类型不认识', { kind: 'design_around' }, '没有“design_around”这个类型'],
])('重拆可能改好的：%s', (_, change, expected) => {
  expect(why(change).problems).toContain(expected);
});

it.each([
  ['原文没有写单位', { statement: '衬套限值为 5', metric: '衬套限值', value: 5, unit: '', quotes: [{ page: 1, text: 'Bushing limit is 5 under load' }] }, '有数值没有单位'],
  ['替它写成没有量纲', { statement: '衬套限值为 5', metric: '衬套限值', value: 5, unit: '1', quotes: [{ page: 1, text: 'Bushing limit is 5 under load' }] }, '有数值没有单位'],
  ['不填数值，只写进结论', { statement: '衬套限值不超过 5', metric: null, value: null, unit: null, quotes: [{ page: 1, text: 'Bushing limit is 5 under load' }] }, '有数值没有单位'],
  ['单位不在表内', { statement: '预紧力为 3 ksi', metric: '预紧力', value: 3, unit: 'ksi', quotes: [{ page: 1, text: 'Preload is 3 ksi' }] }, '单位 ksi 不在允许的单位表内'],
])('原文本身缺少的，不用重拆：%s', (_, change, expected) => {
  const { problems, final } = why({ conditions: '', ...change });
  expect(problems).toBe('');
  expect(final).toContain(expected);
});

it('失效模式不写严重度；没有部位的不编，按机理存进待处理', () => {
  const failure = { kind: 'failure_mode', statement: '销轴磨损 0.4 mm 时页板下垂', conditions: '', metric: '磨损量', value: 0.4, unit: 'mm', symptoms: ['leaf_sagging'], required_measure: '更换销轴', quotes: [{ page: 2, text: 'Leaf sagging occurs when the pin wears by 0.4 mm. Replace the pin.' }] };
  const c = audit(failure);
  expect([c.problems, c.final]).toEqual([[], []]);
  expect(toRecord('DK-MAN-002', c.record)).toMatchObject({ kind: 'failure_mode', severity: null, applies_to: { component_slots: ['pin_joint'] }, credibility: expect.stringContaining('文字由扫描件识别') });
  const lost = audit({ ...failure, slots: [], severity: '高' });
  expect(lost.problems.join()).toContain('没有写明部位');
  expect(toDraft('demo-hinge', lost).record).toMatchObject({ kind: 'mechanism' });
  expect(JSON.stringify(toDraft('demo-hinge', lost))).not.toContain('severity');
});

const plainCheck = (quote: string, statement: string, more: object = {}) => {
  const page = { no: 1, heading: null, firstLine: null, text: quote, scanned: false };
  const { problems, final } = auditConclusion(readClaimed({ kind: 'baseline', statement, conditions: '', quotes: [{ page: 1, text: quote }], ...more }), { ...ctx, pages: new Map([[1, page]]) });
  return [...problems, ...final].join('；');
};
it.each([
  ['Gap from 0.1 to 0.3 mm.', ['间隙为 0.1 至 0.3 mm', '间隙为 0.1 mm 至 0.3 mm', '间隙为 0.1–0.3 mm']],
  ['Gap 0.1–0.3 mm here.', ['间隙为 0.1～0.3 mm', '间隙为 0.1 mm 到 0.3 mm']],
  ['Gap 0.1~0.3 mm here.', ['间隙为 0.1~0.3 mm']],
  ['Gap 0.1-0.3 mm here.', ['间隙为 0.1-0.3 mm', '间隙为 0.1 mm 到 0.3 mm']],
  ['Length 5 ± 0.1 mm here.', ['长度为 5±0.1 mm', '长度为 5 mm，偏差 0.1 mm']],
  ['Loads of 5, 10 and 20 N were used.', ['载荷取 5、10 和 20 N', '载荷取 5 N、10 N 和 20 N']],
])('范围、公差和并列只写一次单位的，前面的数也算有单位：%s', (quote, statements) => {
  for (const s of statements) expect([s, plainCheck(quote, s)]).toEqual([s, '']);
  expect(plainCheck('Length 5 ± 0.1 mm here.', '长度为 5±0.1 mm', { metric: '长度', value: 5, unit: 'mm' })).toBe('');
});
it.each([
  ['整个范围都没有单位', 'Gap from 1 to 3 here.', '间隙为 1 至 3', '有数值没有单位'],
  ['引文没有单位，结论自己加上', 'Gap from 1 to 3 here.', '间隙为 1 至 3 mm', '不在引文里'],
  ['范围的上限写错', 'Gap from 0.1 to 0.3 mm.', '间隙为 0.1 至 0.4 mm', '不在引文里'],
  ['逗号隔开的是两件事', 'Load is 5, 0.2 mm gap.', '载荷为 5，间隙 0.2 mm', '有数值没有单位'],
  ['逗号隔开，结论替它补上单位', 'Load is 5, 0.2 mm gap.', '载荷为 5 mm，间隙 0.2 mm', '不在引文里'],
])('范围里的反例：%s', (_, quote, statement, expected) => {
  expect(plainCheck(quote, statement)).toContain(expected);
});
it('填了数值以后，结论里别的数没有单位的仍不发布；比值只认写在它旁边的', () => {
  const quote = 'Gap 0.2 mm, load must not exceed 5 here.';
  expect(plainCheck(quote, '间隙 0.2 mm，载荷不超过 5', { metric: '间隙', value: 0.2, unit: 'mm' })).toContain('有数值没有单位：结论里的 5');
  const ratio = 'The ratio is 4; load must not exceed 5 here.';
  expect(plainCheck(ratio, '比值为 4')).toBe('');
  expect(plainCheck(ratio, '载荷不超过 5')).toContain('有数值没有单位');
  expect(plainCheck(ratio, '载荷不超过 5', { metric: '载荷', value: 5, unit: '1' })).toContain('有数值没有单位');
});

it('结论相同而条件或指标不同的都留下；真正重复的只留一条并计数', async () => {
  const text = 'Wear limit is 0.2 mm when dry. Wear limit is 0.2 mm when oiled.';
  const one = (conditions: string, quote: string) => ({ kind: 'baseline', statement: '磨损不超过 0.2 mm', conditions, metric: '磨损限值', value: 0.2, unit: 'mm', quotes: [{ page: 1, text: quote }] });
  const list = [one('干摩擦', 'Wear limit is 0.2 mm when dry.'), one('有润滑', 'Wear limit is 0.2 mm when oiled.'), one('干摩擦', 'Wear limit is 0.2 mm when dry.')];
  const got = await splitBatch(async () => JSON.stringify({ language: 'en', conclusions: list }), { pages: [{ no: 1, heading: null, firstLine: null, text }] }, { ...ctx, title: '示例', metrics: new Map(), scanned: new Set() }, () => {});
  expect(got.conclusions.map((c) => c.record.conditions)).toEqual(['干摩擦', '有润滑']);
  expect(got.repeated).toBe(1);
});

it('跨页的一条前一批没有通过、后一批通过了的，不当作重复丢掉', () => {
  const quotes = [{ page: 1, where: '第 1 页', text: 'Pin wear limit is' }, { page: 2, where: '第 2 页', text: '0.2 mm when dry.' }];
  const c: Checked = { ...audit(), quotes: [quotes[1]!] };
  const old = { record: { ...c.record, statement: '另一种说法' }, quotes };
  expect(isRepeat(c, [{ ...old, reason: '没有来源' }])).toBe(false);
  expect(isRepeat(c, [{ ...old, reason: null }])).toBe(true);
});

it('写入前的检查只退下出错的那几条，编号写在哪里都认得出', () => {
  const errors = [{ where: 'a.yaml', message: 'DK-MAN-001 的来源不存在' }, { where: 'a.yaml DK-MAN-012', message: '格式不对' }, { where: 'schema.yaml', message: '别的问题' }];
  expect([...reasonsOf(errors, ['DK-MAN-001', 'DK-MAN-002', 'DK-MAN-01', 'DK-MAN-012'])]).toEqual([['DK-MAN-001', 'DK-MAN-001 的来源不存在'], ['DK-MAN-012', '格式不对']]);
});

it('字段再乱，草稿也存得进待处理', () => {
  for (const raw of [null, 'x', {}, { statement: 5, value: 'abc', quotes: 'none', slots: 3 }, { ...good, kind: 'structure', quotes: [{ page: 'one', text: 7 }] }, { ...good, kind: 'failure_mode', slots: ['frame'] }]) {
    const c = auditConclusion(readClaimed(raw), ctx);
    expect(c.problems.length).toBeGreaterThan(0);
    expect(() => toDraft('demo-hinge', c)).not.toThrow();
  }
});

it('处理方法页：文档流程除审定外都已开放', () => {
  expect(METHODS.document.steps.filter((s) => !s.open).map((s) => s.name)).toEqual(['审定']);
});
