import { describe, expect, it } from 'vitest';
import { callModel } from '@mech-design/server';
import { METHODS, metricName } from '@mech-design/shared';
import {
  type AuditContext, auditConclusion, decimalStyle, findRepeats, isListed, judgePage, locate, measures, onlyRepeated, pageNames, PdfReader, readClaimed, readPassages, reasonsOf, reclaim, splitBatch, toDraft, toRecord, whereOf,
} from '@mech-design/wiki-compiler';
import { buildTestPdf, scanned } from '../pdf.ts';

const LONG = 'The pin wear limit is 0.2 mm under dry running.\n'.repeat(8);

type TestPages = Parameters<typeof buildTestPdf>[0];
async function readAll(pages: TestPages, limits?: ConstructorParameters<typeof PdfReader>[1]) {
  const pdf = new PdfReader(buildTestPdf(pages), limits);
  try {
    const found = [];
    for (let no = 1, count = await pdf.open(); no <= count; no++) found.push({ no, ...judgePage(await pdf.read(no)) });
    return found;
  } finally {
    pdf.close();
  }
}

it('逐页判断：文字页、扫描页、空白页、只有页码的扫描页，画不出来的图片不当作空白', async () => {
  const page = await scanned(LONG);
  const broken = { ...page, filter: 'JPXDecode', image: Buffer.alloc(400) };
  const pages = await readAll([LONG, page, '', await scanned(LONG, 'Page 4'), broken, 'short text']);
  expect(pages.map((p) => p.state)).toEqual(['ready', 'to_scan', 'blank', 'to_scan', 'failed', 'ready']);
}, 30_000);

it('图片里的正文不会不声不响地漏掉：按实际面积算，切成细条的也合起来算', async () => {
  const page = await scanned(LONG);
  const at = (w: number, h: number) => `q ${w} 0 0 ${h} 0 0 cm /Im1 Do Q`;
  // pdfjs 把连着的小图合成一次，位置写在参数里
  const strips = Array.from({ length: 40 }, (_, i) => `q 612 0 0 19.8 0 ${i * 19.8} cm /Im1 Do Q`).join('\n');
  const small = { image: Buffer.alloc(300, 90), width: 10, height: 10, filter: 'ASCIIHexDecode' };
  const inline = { ...small, image: Buffer.from('808080'.repeat(100) + '>') };
  const pages = await readAll([
    { ...page, ops: at(612, 554), stamp: 'Page 4' },
    { ...page, ops: at(612, 554), stamp: LONG },
    { ...page, ops: at(300, 200), stamp: LONG },
    { ...page, ops: at(300, 200), stamp: 'Figure 1' },
    { ...page, ops: at(40, 40), stamp: LONG },
    { ...inline, ops: strips, stamp: LONG },
  ]);
  expect(pages.map((p) => [p.state, p.pictures])).toEqual([['to_scan', false], ['to_scan', false], ['ready', true], ['to_scan', false], ['ready', false], ['to_scan', false]]);
}, 30_000);

it('文字转成轮廓、文字层只剩页码的按扫描页识别，整行合成一条路径的也算', async () => {
  const glyph = (k: number) => `${60 + (k % 60) * 6} ${700 - Math.floor(k / 60) * 14} m ${64 + (k % 60) * 6} ${700 - Math.floor(k / 60) * 14} l ${62 + (k % 60) * 6} ${708 - Math.floor(k / 60) * 14} l h`;
  const glyphs = Array.from({ length: 240 }, (_, k) => glyph(k));
  const unused = { image: Buffer.from('80>'), width: 1, height: 1, filter: 'ASCIIHexDecode', stamp: 'Page 4' };
  const rows = [0, 1, 2, 3].map((r) => `${glyphs.slice(r * 60, r * 60 + 60).join(' ')} f`).join('\n');
  const pages = await readAll([{ ...unused, ops: `${glyphs.join(' f\n')} f` }, { ...unused, ops: rows }, { ...unused, ops: `${glyph(0)} f` }]);
  expect(pages.map((p) => p.state)).toEqual(['to_scan', 'to_scan', 'ready']);
}, 30_000);

it('各页都一样的授权声明不算正文', () => {
  const notice = 'Licensed to the demo reader. Copying and sharing are not permitted.\n'.repeat(4);
  const page = (no: number, text: string, pictures: boolean) => ({ no, text, pictures, state: 'ready' as const });
  const pages = [...Array.from({ length: 6 }, (_, i) => page(i + 1, `${notice}Page ${i + 1} of 9`, true)), page(7, `${notice}${LONG}`, true), page(8, notice, false)];
  expect(onlyRepeated(pages)).toEqual([1, 2, 3, 4, 5, 6]);
});

it('PDF 按字号和基线认出上标，相邻的数字不连在一起', async () => {
  const image = { image: Buffer.from('808080>'), width: 1, height: 1, filter: 'ASCIIHexDecode' };
  const ops = 'BT /F1 11 Tf 50 700 Td (Life is 10) Tj /F1 7 Tf 4 Ts (5) Tj 0 Ts /F1 11 Tf ( h here. Gap is 2 x 10) Tj /F1 7 Tf 4 Ts (-3) Tj 0 Ts /F1 11 Tf ( mm.) Tj ET';
  const pdf = new PdfReader(buildTestPdf([{ ...image, ops }]));
  try {
    const { text } = await pdf.read(1);
    expect(measures(text).map((m) => [m.value, m.unit])).toEqual([[100000, 'h'], [0.002, 'mm']]);
    // 专利原件的提取不变
    expect(await pdf.text(1)).not.toContain('^');
  } finally {
    pdf.close();
  }
});

it('扫描页转成 JPEG，画出来的不是空白', async () => {
  const pdf = new PdfReader(buildTestPdf(['text', await scanned(LONG)]));
  try {
    const jpeg = Buffer.from((await pdf.draw(2)).jpeg);
    expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    // 同样大小的白页只有二三十 KB
    expect(jpeg.length).toBeGreaterThan(60_000);
  } finally {
    pdf.close();
  }
}, 30_000);

it('超过上限的只影响那一页：图片太大、读得太久；页数太多的整份不读', async () => {
  const huge = { image: Buffer.alloc(200), width: 50_000, height: 50_000, filter: 'CCITTFaxDecode' };
  const pages = await readAll([LONG, huge, LONG]);
  expect(pages.map((p) => p.state)).toEqual(['ready', 'failed', 'ready']);
  expect(pages[1]!.problem).toContain('1 亿像素');
  await expect(readAll([LONG, LONG, LONG], { pages: 2 })).rejects.toThrow('有 3 页，超过 2 页的上限');
  // 一千多万笔的矢量图，同步画很久；子进程结束后换一个接着读
  const slow = { image: Buffer.from('808080>'), width: 1, height: 1, filter: 'ASCIIHexDecode', ops: '0 0 m 600 700 l S\n'.repeat(600_000) };
  const pdf = new PdfReader(buildTestPdf([LONG, slow, LONG]), { pageTimeout: 300 });
  try {
    await pdf.open();
    await expect(pdf.read(2)).rejects.toThrow('没有读完');
    expect(judgePage(await pdf.read(3)).state).toBe('ready');
  } finally {
    pdf.close();
  }
}, 60_000);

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

it('HTML 按章节定位，同名的分开，没有章节的写第几段；相邻两格和上标的数字不连在一起', () => {
  const html = '<p>Intro line.</p><h2>2 #Wear</h2><p>First wear note.</p><table><tr><td>5</td><td>10</td></tr></table><h2>2 #Wear</h2><p>Second: 10<sup>5</sup> cycles.</p>';
  const { pages } = readPassages('html', Buffer.from(html));
  const where = (quote: string) => { const p = pages.find((x) => locate(x.text, quote))!; return whereOf('html', p, locate(p.text, quote)!); };
  expect(where('Intro line.')).toBe('第 1 段');
  expect(where('First wear note.')).toBe('“2 ＃Wear”一节');
  expect(where('Second')).toBe('“2 ＃Wear（第 2 处）”一节');
  const text = pages.map((p) => p.text).join('\n');
  expect(text).toContain('5 ｜ 10');
  expect(text).toContain('10^5');
});

it('HTML 相邻的块不论什么标签都隔开，行内标签不隔开', () => {
  const read = (html: string) => readPassages('html', Buffer.from(html));
  for (const [a, b] of [['dd', 'dd'], ['dt', 'dd'], ['caption', 'td'], ['figcaption', 'p'], ['figure', 'figure'], ['ul', 'ol'], ['main', 'address'], ['li', 'li'], ['unknown-tag', 'unknown-tag'], ['td', 'td']]) {
    const text = read(`<div><${a}>Load 5</${a}><${b}>10 N</${b}></div>`).pages.map((p) => p.text).join('\n');
    expect([a, b, measures(text).map((m) => m.value)]).toEqual([a, b, [5, 10]]);
  }
  expect(read('<p>Load <b>1</b><span>0</span> N</p>').pages[0]!.text).toBe('Load 10 N');
  expect(measures(read('<p><math><mn>2</mn><mo>×</mo><msup><mn>10</mn><mn>3</mn></msup></math> N</p>').pages[0]!.text)[0]).toMatchObject({ value: 2000, unit: 'N' });
  expect(read('<p>x</p><img src="a.png"><figure><img></figure>').images).toBe(2);
});

it('一行很长时，不从数字和单位中间切开', () => {
  const tail = 'wear limit 0.25 mm, load -20 degC, torque 35 N·m, range 0.1 to 0.3 mm, ';
  for (let shift = 0; shift < tail.length; shift++) {
    const line = 'x'.repeat(2900 + shift - tail.length) + ', ' + tail.repeat(4);
    const { pages } = readPassages('txt', Buffer.from(line));
    expect(pages.length).toBeGreaterThan(1);
    const found = new Set(pages.flatMap((p) => measures(p.text).map((m) => `${m.value} ${m.unit}`)));
    expect([...found].sort()).toEqual(['-20 degC', '0.1 mm', '0.25 mm', '0.3 mm', '35 N·m']);
  }
  // 没有空白也没有标点的
  const { pages } = readPassages('txt', Buffer.from('字'.repeat(2998) + '0.25mm' + '字'.repeat(50)));
  expect(pages.some((p) => p.text.includes('0.25mm'))).toBe(true);
});

it('TXT 按原文件的行号定位，长文切开后行号不变', () => {
  const lines = Array.from({ length: 300 }, (_, i) => (i % 3 ? `Line number ${i + 1} of the note.` : ''));
  const { pages } = readPassages('txt', Buffer.from(lines.join('\r\n')));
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

const read = (text: string, options: object = {}) => measures(text, options).map((m) => (m.unclear ? '?' : `${m.value} ${m.unit}`));
it.each<[string, string[], object?]>([
  ['35 Nm', ['35 N·m']], ['-20 degC', ['-20 degC']], ['5 mm2', ['5 mm2']], ['5 mm²', ['5 mm2']], ['10⁵ h', ['100000 h']], ['10^5 h', ['100000 h']], ['2.5×10⁻³ mm', ['0.0025 mm']], ['2.5 x 10^-3 mm', ['0.0025 mm']],
  ['10 5 h', ['?']], ['2.5×10-3 mm', ['?']], ['5½ mm', ['?']], ['10 000 h', ['10000 h']],
  ['0,2 mm', ['0.2 mm']], ['0,250 mm', ['0.25 mm']], ['1,234 mm', ['1234 mm']], ['1,234 mm', ['?'], { style: 'comma' }], ['12,5 mm', ['12.5 mm'], { style: 'comma' }], ['12,5 mm', ['?']], ['1.234,5 N', ['1234.5 N'], { style: 'comma' }],
  ['1.234 mm', ['1.234 mm']], ['1.234 mm', ['?'], { style: 'comma' }], ['M8 to ISO 286-2, H7', []], ['5\nmm wide', ['5 mm']], ['3 ksi', ['3 ksi']],
  ['40 percent and 60\npercent of', ['40 %', '60 %']], ['60\n% of', ['60 %']], ['72\nhours', ['72 h']], ['30\nseconds', ['30 s']], ['连续 72\n小时', ['72 h']],
  ['5\nm is', ['5 1']], ['5\nsecond gear', ['5 1']], ['共 5\n米字形', ['5 1']],
  ['45\n° for', ['45 deg']], ['转过 45\n度', ['45 deg']], ['5\n元', ['5 CNY']], ['950\n% Elongation 12', ['950 1', '12 1']], ['5\nsec. 4.2 gives', ['5 1', '4.2 1']],
])('读出数量：%s', (text, expected, options) => {
  expect(read(text, options)).toEqual(expected);
});
it('小数点还是逗号，看语种和实际写法，对不上的算分不清', () => {
  expect([decimalStyle('Spiel 0,2 mm', 'de'), decimalStyle('Spiel 12 mm', 'de'), decimalStyle('gap 0.2 mm', 'en'), decimalStyle('gap 2 mm', 'en')]).toEqual(['comma', 'comma', 'point', 'point']);
  expect([decimalStyle('Spiel 0.2 mm', 'de'), decimalStyle('gap 0,2 mm', 'en'), decimalStyle('0,2 mm or 0.3 mm', 'de'), decimalStyle('gap 2 mm', 'en', true), decimalStyle('2 mm')]).toEqual(Array(5).fill('unsure'));
});

it('合格的结论：引文换成原文，来源写页码，可信程度按资料类型写', () => {
  const c = audit();
  expect([c.problems, c.final]).toEqual([[], []]);
  expect(c.quotes).toEqual([{ page: 1, where: '第 1 页', text: 'Pin wear limit is 0.2 mm' }]);
  expect(toRecord('DK-MAN-001', c.record)).toMatchObject({ sources: ['REF-001#第 1 页'], reviewed_by: null, credibility: '手册所述，未经实测验证；由大模型提炼' });
  expect(audit({ conditions: '' }).record.conditions).toMatch(/^UNKNOWN/);
  // 只换写法，不换算
  expect(why({ statement: '摩擦系数为 0.12', metric: '摩擦系数', value: 0.12, unit: '1', conditions: '', quotes: [{ page: 1, text: 'The friction coefficient is 0.12 in air' }] })).toEqual({ problems: '', final: '' });
});

describe('单位的写法', () => {
  it.each<[string, string]>([
    ['0.3 newtons (N)', '0.3 N'], ['0.3\nnewtons', '0.3 N'], ['300 m/s/s.', '300 m/s2'], ['2 m/sec²', '2 m/s2'], ['3 meters per second squared', '3 m/s2'], ['3 meters per second per second', '3 m/s2'],
    ['240 mm/second', '240 mm/s'], ['240 mm per second', '240 mm/s'], ['40 newtons per millimeter', '40 N/mm'], ['5 newton-meters', '5 N·m'], ['5 Newton metres', '5 N·m'], ['5 grams per cubic centimeter', '5 g/cm3'],
    ['25 mph', '25 mph'], ['25 miles per hour', '25 mph'], ['30 kilometers per hour', '30 km/h'], ['300 revolutions per minute', '300 rpm'], ['300 rev/min', '300 rpm'], ['5 microns', '5 um'], ['8 Mpa', '8 MPa'],
    ['5 牛顿', '5 N'], ['5 牛·米', '5 N·m'], ['3 米/秒²', '3 m/s2'], ['3 米/秒', '3 m/s'], ['300 转/分', '300 rpm'], ['20 兆帕', '20 MPa'], ['25 公里/小时', '25 km/h'], ['2 公斤', '2 kg'],
    ['3 meters per second²', '3 m/s2'], ['5 newton-\nmeters', '5 N·m'], ['3 meters / second', '3 m/s'], ['4 newtons-per-millimeter', '4 N/mm'], ['5 newton.meter', '5 N·m'], ['5 N / mm', '5 N/mm'], ['5 millimeters²', '5 mm2'], ['5 牛顿 · 米', '5 N·m'], ['5 牛毫米', '5 N·mm'], ['3 米每秒平方', '3 m/s2'],
  ])('只换写法，不换算：%s', (text, expected) => {
    expect(measures(text).map((m) => `${m.value} ${m.unit}`)).toEqual([expected]);
  });
  it.each([
    '5 newtons per tooth', '3 meters per minute', '5 kilogram-force', '5 kg-force', '5 watt hours', '5 newton-seconds', '5 meters squared', '5 公斤力', '5 牛顿每米', '90 度/秒', '300 转每秒', '40 newtons per mm²', '30 kilometers per hour²', '5 kilograms of force', '10 kW hours', '10 kW-hr', '5 Pa sec', '5 ms-2', '5 cm H2O', '5 kPa per minute', '5 cm per second', '25 miles per hour per second', '300 revolutions per minute per volt',
    '40 牛/毫米²', '5 厘米²', '3 毫米/秒²', '5 千牛米', '5 牛/mm²', '5 千瓦时', '5 帕秒', '5 兆帕/s', '20 psi', '300 °F', '2 inches',
  ])('合起来不在表内的不取前一半，英制仍不放开：%s', (text) => {
    const [only, ...more] = measures(text);
    expect([more.length, only!.unit === '1' || isListed(only!.unit)]).toEqual([0, false]);
  });
  it('后面的普通词不并进单位，动词和符号不当作单位', () => {
    const units = (text: string) => measures(text).map((m) => `${m.value} ${m.unit}`);
    expect(['a 10 mm squared shaft', '20 kg force the lever', 'the valve 12 meters the flow', 'a 10 cm bar', '5 ms-10 ms', '10 mm × 20 mm', '加载 5 牛时', 'Allowable load, Pa | 500 | 700'].map(units)).toEqual([
      ['10 mm'], ['20 kg'], ['12 1'], ['10 cm'], ['5 ms', '10 ms'], ['10 mm', '20 mm'], ['5 N'], ['500 1', '700 1'],
    ]);
  });
  it('公制和 mph 成对的，指标填公制；只写了 mph 的照填', () => {
    const speed = (value: number, unit: string) => ({ metric: '车速', value, unit });
    const both = 'It runs at 40 km/h (25 mph) here.';
    expect(plainCheck(both, '车速为 40 km/h（25 mph）', speed(40, 'km/h'))).toBe('');
    expect(plainCheck(both, '车速为 25 mph', speed(25, 'mph'))).toContain('填公制的 40 km/h');
    expect(plainCheck('It runs at 25 mph here.', '车速为 25 mph', speed(25, 'mph'))).toBe('');
  });
  it('圈数、个数和每齿的量照旧', () => {
    expect(measures('10 revolutions, 6 degrees of freedom, 0.1 mm per tooth').map((m) => m.unit)).toEqual(['1', '1', 'mm']);
  });
  it('结论换成通用写法的通过；换算过、截掉一半的拦下', () => {
    const quote = 'At 25 mph a spring force of 0.3 newtons gives the pin 300 m/s/s here.';
    expect(plainCheck(quote, '25 mph 时，0.3 N 的弹簧力使销轴加速度为 300 m/s2', { metric: '加速度', value: 300, unit: 'm/s/s' })).toBe('');
    expect(plainCheck(quote, '11 m/s 时弹簧力为 0.3 N')).toContain('不在引文里');
    expect(plainCheck('Tighten to 5 newton-meters here.', '拧紧力为 5 N')).toContain('不在引文里');
    expect(plainCheck('The chain runs at 3 meters per second here.', '链条移动 3 m')).toContain('不在引文里');
  });
});

it('引文在数字和 percent 之间换行，结论照常通过；换了数的仍查出来', () => {
  const quote = 'For 40 percent of the time one pair is in contact and 60\npercent of the time two pairs are.';
  expect(plainCheck(quote, '40% 的时间一对齿接触，60% 的时间两对齿接触')).toBe('');
  expect(plainCheck(quote, '40% 的时间一对齿接触，70% 的时间两对齿接触')).toContain('不在引文里');
  // 下一行的开头不是上一行的单位
  expect(plainCheck('Tensile strength 950\n% Elongation 12', '抗拉强度为 950%')).not.toBe('');
  expect(plainCheck('The safety factor is 5\nsec. 4.2 gives the details.', '安全系数为 5 s')).not.toBe('');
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

const failure = {
  kind: 'failure_mode', statement: '销轴磨损 0.4 mm 时页板下垂', conditions: '', metric: '磨损量', value: 0.4, unit: 'mm', symptoms: ['leaf_sagging'], required_measure: '更换销轴',
  quotes: [{ page: 2, text: 'Leaf sagging occurs when the pin wears by 0.4 mm.' }], measure_quote: [{ page: 2, text: 'Replace the pin.' }],
};
it('失效模式不写严重度；没有部位的不编，按机理存进待处理', () => {
  const c = audit(failure);
  expect([c.problems, c.final]).toEqual([[], []]);
  expect(toRecord('DK-MAN-002', c.record)).toMatchObject({ kind: 'failure_mode', severity: null, applies_to: { component_slots: ['pin_joint'] }, credibility: expect.stringContaining('文字由扫描件识别') });
  const lost = audit({ ...failure, slots: [], severity: '高' });
  expect(lost.problems.join()).toContain('没有写明部位');
  expect(toDraft('demo-hinge', lost).record).toMatchObject({ kind: 'mechanism' });
  expect(JSON.stringify(toDraft('demo-hinge', lost))).not.toContain('severity');
});
it('失效模式的措施须另带引文；原文没有写措施的直接进入待处理，不退回去补', () => {
  expect(why({ ...failure, required_measure: '', measure_quote: [] })).toEqual({ problems: '', final: expect.stringContaining('没有写明对应措施') });
  expect(why({ ...failure, required_measure: '定期更换销轴', measure_quote: [] }).problems).toContain('对应措施没有引文');
  expect(why({ ...failure, measure_quote: [{ page: 2, text: 'Replace the pin every year.' }] }).problems).toContain('找不到');
  expect(why({ ...failure, required_measure: '磨损到 0.4 mm 时更换销轴' }).problems).toContain('对应措施里的 0.4 mm 不在引文里');
  // 存进采集库再读出来，仍分得清哪一段是措施的依据
  const stored = audit(failure);
  expect(auditConclusion(reclaim(stored), ctx)).toMatchObject({ problems: [], final: [], quotes: stored.quotes });
});

const plainCheck = (quote: string, statement: string, more: object = {}, language?: string, text = quote) => {
  const page = { no: 1, heading: null, firstLine: null, text, scanned: false };
  const { problems, final } = auditConclusion(readClaimed({ kind: 'baseline', statement, conditions: '', quotes: [{ page: 1, text: quote }], ...more }, language), { ...ctx, pages: new Map([[1, page]]) });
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

it.each([
  ['扭矩截成力', 'Tightening torque is 35 Nm here.', 'Tightening torque is 35 N', '拧紧值为 35 N', 35, 'N'],
  ['负号留在外面', 'Keep at -20 degC here.', '20 degC here.', '温度为 20 degC', 20, 'degC'],
  ['整数部分留在外面', 'Length of 10.25 mm here.', '0.25 mm here.', '长度为 0.25 mm', 0.25, 'mm'],
  ['面积截成长度', 'Contact area 5 mm2 here.', 'Contact area 5 mm', '接触为 5 mm', 5, 'mm'],
  ['上标留在外面', 'Contact area 5 mm² here.', 'Contact area 5 mm', '接触为 5 mm', 5, 'mm'],
  ['指数留在外面', 'Life is 2.5×10⁻³ h here.', 'Life is 2.5', '寿命为 2.5', 2.5, ''],
])('引文从数字或单位中间截断的不通过：%s', (_, page, quote, statement, value, unit) => {
  const more = { metric: '示例', value, unit, quotes: [{ page: 1, text: quote }] };
  expect(plainCheck(quote, statement, more, 'en', page)).toContain('中间截断');
  expect(plainCheck(quote, statement, { quotes: more.quotes }, 'en', page)).toContain('中间截断');
});
it('同样的字在这一页出现几次的，取没有截断的那一处', () => {
  expect(plainCheck('Load is 35 N', '载荷为 35 N', {}, 'en', 'Load is 35 Nm. Load is 35 N.')).toBe('');
});
it('分开写的单位合起来算：扭矩不会当成力，后面是介词的不误伤', () => {
  const read = (s: string) => measures(s).map((q) => `${q.value} ${q.unit}`);
  for (const s of ['35 N-m', '35 N m', '35 N\u202fm', '35 N · m', '35 N\nm.']) expect(read(s), s).toEqual(['35 N·m']);
  expect(['5 m s⁻¹', '9 m s^-2', '10 N mm⁻²', '5 N m/rad', '3 Pa s'].map((s) => read(s)[0])).toEqual(['5 m/s', '9 m/s2', '10 N/mm2', '5 N·m/rad', '3 Pa·s']);
  expect(['3 mm-5 mm', '10 mm in the', '5 N in total', '5 N and 3 m', '8 N, m is mass'].map(read)).toEqual([['3 mm', '5 mm'], ['10 mm'], ['5 N'], ['5 N', '3 m'], ['8 N']]);
  const torque = (value: number, unit: string) => ({ metric: '扭矩', value, unit });
  for (const written of ['35 N-m', '35 N m']) {
    expect(plainCheck(`Torque is ${written} here.`, '扭矩为 35 N·m', torque(35, 'N·m'))).toBe('');
    expect(plainCheck(`Torque is ${written} here.`, '载荷为 35 N', torque(35, 'N'))).not.toBe('');
    // 引文只截到前一半
    expect(plainCheck('Torque is 35 N', '载荷为 35 N', torque(35, 'N'), 'en', `Torque is ${written} here.`)).not.toBe('');
  }
});
it('上标读成乘方：对的通过，读错的不通过，分不清的进入待处理', () => {
  expect(plainCheck('Life is 10⁵ h here.', '寿命为 100000 h', { metric: '寿命', value: 100000, unit: 'h' })).toBe('');
  expect(plainCheck('Life is 10⁵ h here.', '寿命为 10^5 h')).toBe('');
  expect(plainCheck('Life is 10⁵ h here.', '寿命为 105 h', { metric: '寿命', value: 105, unit: 'h' })).toContain('不在引文里');
  expect(plainCheck('Gap is 2.5×10⁻³ mm here.', '间隙为 0.0025 mm', { metric: '间隙', value: 0.0025, unit: 'mm' })).toBe('');
  expect(plainCheck('Gap is 2.5×10⁻³ mm here.', '间隙为 3 mm')).toContain('不在引文里');
  expect(plainCheck('Gap is 2.5×10-3 mm here.', '间隙为 0.0025 mm', { metric: '间隙', value: 0.0025, unit: 'mm' })).toContain('分不清');
});
it('小数逗号按语种读：对的通过，差十倍、千倍的不通过，分不清的进入待处理', () => {
  const one = (value: number, unit = 'mm') => ({ metric: '间隙', value, unit });
  expect(plainCheck('Das Spiel ist 0,2 mm hier.', '间隙为 0.2 mm', one(0.2), 'de')).toBe('');
  expect(plainCheck('Das Spiel ist 0,250 mm hier.', '间隙为 0.25 mm', one(0.25), 'de')).toBe('');
  expect(plainCheck('Das Spiel ist 0,2 mm hier.', '间隙为 2 mm', one(2), 'de')).toContain('不在引文里');
  expect(plainCheck('Das Spiel ist 0,250 mm hier.', '间隙为 250 mm', one(250), 'de')).toContain('不在引文里');
  for (const value of [1.234, 1234]) expect(plainCheck('Die Lange ist 1,234 mm hier.', `长度为 ${value} mm`, one(value), 'de')).toContain('分不清是千分位还是小数');
  expect(plainCheck('The length is 1,234 mm here.', '长度为 1234 mm', one(1234), 'en')).toBe('');
});
it('照抄与所在页和前后页的全文比，不只比引文；适用条件和措施也查', () => {
  const text = '本页说明销轴在干摩擦条件下连续运转时须定期检查磨损量并在超过限值以前更换以免页板下垂影响使用。磨损限值为 0.2 mm。';
  const pages = new Map([[1, { no: 1, heading: null, firstLine: null, text: '前一页。', scanned: false }], [2, { no: 2, heading: null, firstLine: null, text, scanned: false }], [3, { no: 3, heading: null, firstLine: null, text: '磨损限值见前一页的规定。', scanned: false }]]);
  const check = (change: object, page = 2) => auditConclusion(readClaimed({ kind: 'mechanism', statement: '磨损有限值', conditions: '', quotes: [{ page, text: page === 2 ? '磨损限值为 0.2 mm' : '磨损限值见前一页' }], ...change }), { ...ctx, pages }).problems.join('；');
  const long = '销轴在干摩擦条件下连续运转时须定期检查磨损量并在超过限值以前更换';
  expect(check({})).toBe('');
  expect(check({ statement: long })).toContain('照抄');
  // 换掉标点和空白也算
  expect(check({ statement: long.replace('须', '，须 ') })).toContain('照抄');
  expect(check({ conditions: long })).toContain('照抄');
  expect(check({ kind: 'failure_mode', slots: ['pin_joint'], required_measure: long, measure_quote: [{ page: 2, text: '更换以免页板下垂' }] })).toContain('照抄');
  expect(check({ statement: long }, 3)).toContain('照抄');
});
it('不填数值时，结论、条件和措施里的单位也须在表内', () => {
  const text = 'Preload is 3 ksi at 20 psi. Retighten to 4 ksi.';
  const more = { quotes: [{ page: 1, text: 'Preload is 3 ksi at 20 psi.' }] };
  expect(plainCheck('x', '预紧力为 3 ksi', more, 'en', text)).toContain('单位 ksi 不在允许的单位表内');
  expect(plainCheck('x', '预紧力有规定', { ...more, conditions: '压力 20 psi' }, 'en', text)).toContain('单位 psi 不在允许的单位表内');
  expect(plainCheck('x', '预紧力不足会松动', { ...more, kind: 'failure_mode', slots: ['pin_joint'], required_measure: '重新拧紧到 4 ksi', measure_quote: [{ page: 1, text: 'Retighten to 4 ksi.' }] }, 'en', text)).toContain('单位 ksi 不在允许的单位表内');
  expect(plainCheck('x', '压力为 3 兆帕', more, 'en', text)).toContain('3 MPa 不在引文里');
  expect(plainCheck('x', '预紧力为 3 磅', more, 'en', text)).toContain('单位 磅 不在允许的单位表内');
});

it('公制后面括注的英制，与原文成对的通过；单独用、数写错、配错对的不通过', () => {
  const one = 'Operation above 149 °C (300 °F) is not recommended, and 121 °C (250 °F) is safe.';
  const at = (value: number) => ({ metric: '温度', value, unit: 'degC' });
  expect(plainCheck(one, '不建议高于 149 °C（300 °F）', at(149))).toBe('');
  expect(plainCheck(one, '不建议高于 149 °C', at(149))).toBe('');
  expect(plainCheck('Run between 71 and 149 °C\n(160 and 300 °F) only.', '在 71 到 149 °C（160 到 300 °F）之间运行')).toBe('');
  expect(plainCheck('Heat it to 300 °F (149 °C) first.', '先加热到 149 °C（300 °F）')).toBe('');
  expect(plainCheck('Stress is 1.4 GPa (200 000 psi) here.', '应力为 1.4 GPa（200000 psi）', { metric: '应力', value: 1.4, unit: 'GPa' })).toBe('');
  expect(plainCheck(one, '运行有要求', { conditions: '高于 149 °C（300 °F）' })).toBe('');
  expect(plainCheck(one, '不建议高于 300 °F')).toContain('单位 °F 不在允许的单位表内');
  expect(plainCheck(one, '不建议高于 149 °C（310 °F）')).toContain('不成对');
  expect(plainCheck(one, '不建议高于 149 °C（250 °F）')).toContain('不成对');
  // 原文没有括注，结论自己换算的
  expect(plainCheck('Operation above 149 °C is not recommended.', '不建议高于 149 °C（300 °F）')).not.toBe('');
  // 引文没有把括注包括进来
  expect(plainCheck('x', '不建议高于 149 °C（300 °F）', { quotes: [{ page: 1, text: 'Operation above 149 °C' }] }, 'en', one)).not.toBe('');
  expect(plainCheck(one, '不建议高于 300 °F', { metric: '温度', value: 300, unit: '°F' })).toContain('不在允许的单位表内');
});
it('比值和系数认复数，句子换行后仍算同一句；短行多半是表格，不接', () => {
  const quote = 'Gears are generally designed with contact ratios of 1.2 to\n1.6.';
  expect(plainCheck(quote, '接触比一般取 1.2 至 1.6')).toBe('');
  const two = 'These gears have contact ratios greater\nthan 2 in all cases.';
  expect(plainCheck(two, '接触比大于 2', { metric: '接触比', value: 2, unit: '1' })).toBe('');
  expect(plainCheck('The ratio is\n1.6 here.', '比值为 1.6')).toBe('');
  // 没有填单位的不替它补
  expect(plainCheck(two, '接触比大于 2', { metric: '接触比', value: 2 })).toContain('没有单位');
  expect(plainCheck('Gear ratio\nmax load 5', '最大载荷为 5')).toContain('有数值没有单位');
  expect(plainCheck('The contact ratios vary. The load is 5 here.', '载荷为 5')).toContain('有数值没有单位');
});
it.each<[string, string, string, object?]>([
  ['单位留空，旁边只是提到效率', 'Efficiency drops when the load exceeds 5.', '载荷超过 5 时效率下降', { metric: '载荷', value: 5 }],
  ['factors 作“因素”讲', 'Several factors limit the pressure to 5 here.', '压力不超过 5'],
  ['复数的效率说的是别的数', 'Efficiencies fall as speeds exceed 5 here.', '速度超过 5 时效率下降'],
  ['长表头的下一行', 'Contact ratio   Face width   Speed\nmax load 5', '最大载荷为 5'],
  ['编号只在别的数里出现', 'By eq. (53), the shaft is 54 mm long.', '按式(54)，轴长 54 mm'],
  ['编号只对上一半', 'Use eq. (5-3) here.', '按式(3)计算'],
  ['函数名写错', 'The radius is r_c=1.1 A sin ψ here.', '半径为 r_c=1.1 A cos ψ'],
  ['自变量写错', 'The radius is r_c=1.1 A sin ψ here.', '半径为 r_c=1.1 A sin φ'],
  ['后一个因子写错', 'The width is b=2.25 m_n cos β here.', '宽度为 b=2.25 m_n sin β'],
  ['丢了公式里的符号', 'For this gear ratio the depth is h=2.25 m_n here.', '齿高为 2.25'],
  ['旁边有比值，符号仍须相同', 'For this gear ratio the radius is r_c=1.1 A sin ψ here.', '半径为 r_c=1.1 B sin ψ'],
  ['括注的不是英制', 'Harden to 1.2 mm (600 HK) here.', '淬硬层 1.2 mm（600 HK）'],
  ['括注的硬度写错', 'Harden to 1.2 mm (60 HRC) here.', '淬硬层 1.2 mm（62 HRC）'],
  ['括注的是另一种量', 'It runs at 900 rpm (75 hp) here.', '转速为 900 rpm（75 hp）'],
  ['括注配到公差上', 'Hold the oil at 149 ± 5 °C (300 °F) here.', '油温允许偏差 5 °C（300 °F）'],
])('放宽以后仍要拦下：%s', (_, quote, statement, more = {}) => {
  expect(plainCheck(quote, statement, more)).not.toBe('');
});
it('引文截到公式符号以前的不通过', () => {
  expect(plainCheck('x', '齿高为 2.25', { quotes: [{ page: 1, text: 'the depth is h=2.25' }] }, 'en', 'For this gear ratio the depth is h=2.25 m_n here.')).toContain('中间截断');
});
it.each<[string, string, string, object?]>([
  ['带公差的，括注配标称值', 'Hold the oil at 149 ± 5 °C (300 °F) here.', '油温保持在 149 °C（300 °F）'],
  ['equation 后面换行的是数值', 'The wear limit is not given by the equation\n0.2 mm is the maximum.', '磨损不超过 0.2 mm', { metric: '磨损', value: 0.2, unit: 'mm' }],
  ['下标加了花括号', 'The depth is h=2.25 m_n here.', '齿高为 h=2.25 m_{n}'],
  ['原文丢了下标标记', 'The depth is h=2.25 m n here.', '齿高为 h=2.25 m_n'],
  ['公式行末尾标的编号', 'r_c=1.1 A sin ψ (56)\nis the radius.', '半径按式(56)确定'],
  ['扭矩括注', 'Tighten to 35 N·m (26 ft·lbf) here.', '拧紧到 35 N·m（26 ft·lbf）'],
])('写法不同的照常通过：%s', (_, quote, statement, more = {}) => {
  expect(plainCheck(quote, statement, more)).toBe('');
});
it('公式编号不当作数值；所引的页里没有的编号不通过', () => {
  const quote = 'The factor enters the denominator of the stress equation (eq. (53)).';
  expect(plainCheck(quote, '该系数放在应力方程式(53)的分母中')).toBe('');
  expect(plainCheck(quote, '该系数放在应力方程(53)的分母中')).toBe('');
  expect(plainCheck('Use equations (53) and (54) for bending.', '弯曲按式（53）和（54）计算')).toBe('');
  expect(plainCheck(quote, '该系数放在式(54)的分母中')).toContain('公式编号 54');
  expect(plainCheck('By equation (53) the load is 5 here.', '按式(53)，载荷为 5')).toContain('有数值没有单位：结论里的 5');
  expect(measures('equation (53), 5 mm').map((m) => `${m.value} ${m.unit}`)).toEqual(['5 mm']);
});
it('公式里的符号不当作单位；系数或符号与原文不同的不通过，真正的单位照认', () => {
  const quote = 'The cutter has a radius given by r_c=1.1 A sin ψ (56)';
  expect(plainCheck(quote, '刀具半径按 r_c=1.1 A sin ψ 确定')).toBe('');
  expect(plainCheck(quote, '刀具半径按 r_c=1.2 A sin ψ 确定')).toContain('不在引文里');
  expect(plainCheck(quote, '刀具半径按 r_c=1.1 B sin ψ 确定')).not.toBe('');
  expect(plainCheck('Whole depth is h=2.25 m_n here.', '全齿高为 h=2.25 m_n')).toBe('');
  // m_n 是模数，不是米
  expect(plainCheck('Whole depth is h=2.25 m_n here.', '全齿高为 2.25 m', { metric: '全齿高', value: 2.25, unit: 'm' })).not.toBe('');
  expect(read('Current is 20 A here')).toEqual(['20 A']);
  expect(read('F=5 N sin 30')).toEqual(['5 N', '30 1']);
});

it('结论相同而条件或指标不同的都留下；真正重复的只留一条并计数', async () => {
  const text = 'Wear limit is 0.2 mm when dry. Wear limit is 0.2 mm when oiled.';
  const one = (conditions: string, quote: string) => ({ kind: 'baseline', statement: '磨损不超过 0.2 mm', conditions, metric: '磨损限值', value: 0.2, unit: 'mm', quotes: [{ page: 1, text: quote }] });
  const list = [one('干摩擦', 'Wear limit is 0.2 mm when dry.'), one('有润滑', 'Wear limit is 0.2 mm when oiled.'), one('干摩擦', 'Wear limit is 0.2 mm when dry.')];
  const page = { no: 1, heading: null, firstLine: null, text, scanned: false };
  const got = await splitBatch(async () => JSON.stringify({ language: 'en', conclusions: list }), { pages: [page] }, { ...ctx, pages: new Map([[1, page]]), title: '示例', metrics: new Map() }, () => {});
  expect(got.conclusions.map((c) => c.record.conditions)).toEqual(['干摩擦', '有润滑']);
  expect(got.repeated).toBe(1);
});

it('前后两批的判重：说法和数值都相同才丢；同一句里的另一件事留下；说法不同的进入待处理', () => {
  const sentence = [{ page: 4, where: '第 4 页', text: 'Wear must stay below 0.2 mm and' }, { page: 5, where: '第 5 页', text: 'the load below 35 N.' }];
  const row = (id: number, batch: number, statement: string, value: number, unit: string, more: object = {}) => ({ id, batch, record: { kind: 'baseline' as const, statement, conditions: '', metric: '限值', value, unit, credibility: 'x', symptom_tags: [], related_records: [] }, quotes: sentence, reason: null as string | null, settled: false, ...more });
  const wear = row(1, 1, '磨损低于 0.2 mm', 0.2, 'mm');
  const load = (more: object = {}) => row(3, 5, '载荷低于 35 N', 35, 'N', { quotes: [sentence[1]!], ...more });
  expect(findRepeats([wear, load()])).toEqual({ drop: [], doubtful: new Map() });
  // 前一批的没有通过，后一批的留下
  expect(findRepeats([wear, row(2, 1, '载荷低于 35 N', 35, 'N', { reason: '没有来源' }), load()]).drop).toEqual([2]);
  expect(findRepeats([wear, row(2, 5, '磨损低于 0.2 mm', 0.2, 'mm')])).toEqual({ drop: [2], doubtful: new Map() });
  const other = findRepeats([wear, row(2, 5, '磨损须控制在 0.2 mm 以下', 0.2, 'mm')]);
  expect(other.drop).toEqual([]);
  expect(other.doubtful.get(2)).toContain('可能与另一条结论重复');
  // 已经发布的不动
  expect(findRepeats([row(2, 1, '磨损低于 0.2 mm', 0.2, 'mm'), { ...row(9, 5, '磨损低于 0.2 mm', 0.2, 'mm'), settled: true }]).drop).toEqual([2]);
});

it('连着的几页合在一起写', () => {
  expect(pageNames('pdf', [2, 3, 4, 5, 9, 11, 12])).toBe('第 2–5、9、11、12 页');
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

it('处理方法页：两条流程都已开放', () => {
  for (const { steps } of Object.values(METHODS)) expect(steps.filter((s) => !s.open)).toEqual([]);
});

describe('硬度', () => {
  const hard = (value: number, unit?: string) => ({ metric: '表面硬度', value, ...(unit ? { unit } : {}) });
  it.each<[string, string, object?]>([
    ['销轴表面硬度不低于 58 HRC。', '销轴表面须达到 58 HRC', hard(58, 'HRC')],
    ['销轴表面硬度不低于 HRC58。', '销轴表面须达到 58 HRC', hard(58, 'HRC')],
    ['销轴表面硬度 HRC≥58。', '销轴表面须达到 HRC58', hard(58, 'HRC')],
    ['Harden the pin to 58 HRc here.', '销轴淬硬到 58 HRC', hard(58, 'HRc')],
    ['销轴表面硬度为 HRC58～62。', '销轴表面取 58~62 HRC'],
    ['销轴表面硬度为 58～62HRC。', '销轴表面取 HRC58~62'],
    ['页板硬度为 HB 220~260。', '页板取 220 至 260 HB'],
    ['Nitride the pin to 900 HV here.', '销轴渗氮到 900 HV', hard(900, 'HV')],
    ['The leaf has 220 HBW here.', '页板为 220 HBW', hard(220, 'HBW')],
    ['Harden to 1.2 mm (60 HRC) here.', '淬硬层 1.2 mm（60 HRC）'],
    ['销轴表面硬度为 HRC58度。', '销轴表面取 58 HRC', hard(58, 'HRC')],
    ['The pin surface is HRC58 min here.', '销轴表面不低于 58 HRC', hard(58, 'HRC')],
    ['销轴齿数为 20、HRC58。', '销轴齿数为 20', { metric: '齿数', value: 20, unit: '1' }],
    ['Pins were tested in HRC 3 times here.', '销轴测 3 次'],
  ])('写明标度的通过：%s', (quote, statement, more = {}) => {
    expect(plainCheck(quote, statement, more)).toBe('');
  });
  it.each<[string, string, string, object, string]>([
    ['没有写标度', '销轴表面硬度不低于 60。', '销轴表面须达到 60', hard(60), '有数值没有单位'],
    ['没有写标度，模型补上', '销轴表面硬度不低于 60。', '销轴表面须达到 60 HRC', hard(60, 'HRC'), '引文里没有 60 HRC'],
    ['数写错', '销轴表面硬度不低于 58 HRC。', '销轴表面须达到 62 HRC', hard(62, 'HRC'), '不在引文里'],
    ['标度写在前面，数写错', '销轴表面硬度不低于 HRC58。', '销轴表面须达到 HRC65', {}, '65 HRC 不在引文里'],
    ['换了标度', '销轴表面硬度不低于 58 HRC。', '销轴表面须达到 58 HV', hard(58, 'HV'), '引文里没有 58 HV'],
    ['HB 写成 HBW', '页板硬度不低于 220 HB。', '页板须达到 220 HBW', hard(220, 'HBW'), '引文里没有 220 HBW'],
    ['去掉试验力', 'Nitride the pin to 600 HV30 here.', '销轴渗氮到 600 HV', hard(600, 'HV'), '引文里没有 600 HV'],
    ['带试验力的照原文写', 'Nitride the pin to 600 HV30 here.', '销轴渗氮到 600 HV30', hard(600, 'HV30'), '单位 HV30 不在允许的单位表内'],
    ...['600 HV 30', '600 HV 0.3', '600 HV(30)', '600 HV/30', '600 HV-30', '600 HV\n30'].map((x): [string, string, string, object, string] => [`试验力分开写：${x}`, `销轴表面硬度为 ${x}。`, '销轴表面须达到 600 HV', hard(600, 'HV'), '分不清']),
    ...['HBW 10', 'HBW 10 / 3000', 'HB 10/3000'].map((x): [string, string, string, object, string] => [`球径分开写：${x}`, `页板硬度为 350 ${x}。`, `页板取 350 ${x.split(' ')[0]}`, hard(350, x.split(' ')[0]), x === 'HB 10/3000' ? '引文里没有' : '分不清']),
    ['标度后面又有一个范围', '销轴材料取 45 HRC 48～52。', '销轴表面取 45 HRC', hard(45, 'HRC'), '分不清'],
    ['硬度当成角度', '销轴表面硬度为 HRC58度。', '销轴表面取 58 度', hard(58, 'deg'), '引文里没有 58 deg'],
    ['硬度当成时间', 'The pin surface is HRC58 min here.', '销轴表面取 58 min', hard(58, 'min'), '引文里没有 58 min'],
    ['前面的个数当成硬度', '销轴齿数为 20、HRC58。', '销轴取 20 HRC', hard(20, 'HRC'), '引文里没有 20 HRC'],
    ['标准号当成硬度', '按 HB 2219 检查页板表面。', '页板表面取 2219 HB', hard(2219, 'HB'), '引文里没有 2219 HB'],
    ['带球径和试验力', 'The leaf has 350 HBW 10/3000 here.', '页板为 350 HBW 10/3000', {}, '单位 HBW10/3000 不在允许的单位表内'],
  ])('仍要拦下：%s', (_, quote, statement, more, expected) => {
    expect(plainCheck(quote, statement, more)).toContain(expected);
  });
  it('引文没有把前面的标度包括进来的不通过', () => {
    const text = '销轴表面硬度为 HRC 58~62，芯部较软。';
    expect(plainCheck('x', '销轴表面取 58~62 HRC', { quotes: [{ page: 1, text: '58~62，芯部较软' }] }, 'zh', text)).not.toBe('');
  });
  it('标度只管自己的数；标准号和试验力不当作硬度', () => {
    expect(read('45 HRC 1.2 mm')).toEqual(['45 HRC', '1.2 mm']);
    expect(read('HRC 1.2 mm')).toEqual(['1.2 mm']);
    expect(read('HRC 3个')).toEqual(['3 1']);
    expect(read('HRC 60±2')).toEqual(['60 HRC', '2 HRC']);
    expect(read('按 HB 5800-1999 和 HB/T 5800 检查')).toEqual([]);
    expect(read('HB 231-76')).toEqual([]);
    expect(read('HV10，900 HV0.3/15')).toEqual(['?', '900 HV0.3/15']);
    expect(read('220 HBS')).toEqual(['220 HBS']);
  });
  it('各标度分开记指标，不与同一指标混用单位相冲突', () => {
    const metric = (more: object) => audit({ conditions: '', ...more }).record.metric;
    expect([metric(hard(58, 'HRC')), metric(hard(900, 'HV')), metric({ ...hard(58, 'HRC'), metric: '表面硬度（HRC）' }), metric({ ...hard(900, 'HV'), metric: '表面硬度 (HRC)' })])
      .toEqual(['表面硬度（HRC）', '表面硬度（HV）', '表面硬度（HRC）', '表面硬度（HV）']);
    expect(metric({})).toBe('销轴磨损限值');
    expect([metricName('洛氏硬度（最小 HRC）', 'HRC'), metricName('表面硬度（HRC）下限', 'HRC'), metricName('硬度 HB', 'HBW'), metricName('间隙', 'mm')]).toEqual(['洛氏硬度（最小 HRC）', '表面硬度（HRC）下限', '硬度（HBW）', '间隙']);
  });
});

describe('表格的单位写在行首', () => {
  const table = 'Property｜Test｜Brass｜Nylon\nYield strength, MPa (psi)｜D 638｜69 (10 000)｜81 (11 800)\nElongation at yield, percent｜D 638｜15｜6.5\nNumber of teeth, N｜T 5｜20｜30\nExpansion, cm/cm °C (in/in °F)｜D 696｜8.8｜8.1\nHardness｜D 785｜94｜118';
  const row = (n: number) => table.split('\n')[n]!;
  const strength = (value: number, unit = 'MPa') => ({ metric: '屈服强度', value, unit });
  it('同一行的数用行首的单位，括号里的用括号里的单位', () => {
    expect(plainCheck(row(1), '尼龙的屈服强度为 81 MPa', strength(81), 'en', table)).toBe('');
    expect(plainCheck(row(1), '黄铜的屈服强度为 69 MPa (10000 psi)', strength(69), 'en', table)).toBe('');
    expect(plainCheck(row(2), '尼龙的屈服伸长率为 6.5%', { metric: '屈服伸长率', value: 6.5, unit: '%' }, 'en', table)).toBe('');
  });
  it.each([
    ['数写错', 1, '屈服强度为 96 MPa', strength(96)],
    ['单位写错', 1, '屈服强度为 69 GPa', strength(69, 'GPa')],
    ['把括号里的英制当成公制', 1, '屈服强度为 10000 MPa', strength(10000)],
    ['试验标准号不是数值', 1, '屈服强度为 638 MPa', strength(638)],
    ['别的行的数', 1, '屈服强度为 15 MPa', strength(15)],
    ['行首是符号，不是单位', 3, '载荷为 20 N', { metric: '载荷', value: 20, unit: 'N' }],
    ['行首没有单位', 5, '强度为 94 MPa', strength(94)],
    ['行首的单位只认得一半', 4, '膨胀为 8.8 cm', { metric: '膨胀', value: 8.8, unit: 'cm' }],
  ])('反例：%s', (_, n, statement, more) => {
    expect(plainCheck(row(n), statement, more, 'en', table)).not.toBe('');
  });
  it('引文没有带上行首的，要求把它抄全', () => {
    expect(plainCheck('69 (10 000)｜81 (11 800)', '屈服强度为 69 MPa', strength(69), 'en', table)).toContain('Yield strength, MPa');
  });
});

it('材料牌号不当作缺单位的数量，但须与原文相同；后面跟着单位的仍是数量', () => {
  const quote = 'The alloy 7075–T6 is stronger than 2024–T4, and EX–53 runs at 315 °C.';
  expect(plainCheck(quote, '7075-T6 的强度高于 2024-T4')).toBe('');
  expect(plainCheck(quote, 'EX–53 的工作温度为 315 °C')).toBe('');
  expect(plainCheck(quote, '7050-T6 的强度高于 2024-T4')).toContain('牌号 7050-T6 不在引文里');
  expect(plainCheck(quote, 'EX-35 的工作温度为 315 °C')).toContain('牌号 EX-35 不在引文里');
  const read = (s: string) => measures(s).map((q) => `${q.value} ${q.unit}`);
  expect(['T-10 mm gap', 'A-5 to 10 mm', 'B-5毫米', 'X-2.5 here'].map(read)).toEqual([['10 mm'], ['5 mm', '10 mm'], ['5 mm'], ['2.5 1']]);
});

it('英文的 degrees 是角度；写明摄氏、华氏的是温度，自由度不是角度', () => {
  const quote = 'The angle A is in a range of 40 to 140 degrees, for example, about 70 degrees.';
  expect(plainCheck(quote, '角度 A 为 40° 至 140°，例如约 70°')).toBe('');
  expect(plainCheck(quote, '角度 A 约为 70 deg', { metric: '角度', value: 70, unit: 'deg' })).toBe('');
  expect(plainCheck(quote, '角度 A 约为 75°')).toContain('不在引文里');
  const read = (s: string) => measures(s).map((q) => `${q.value} ${q.unit}`);
  expect(['120 degrees C', '250 degrees Fahrenheit', '6 degrees of freedom', '1 degree.'].map(read)).toEqual([['120 degC'], ['250 °F'], ['6 1'], ['1 deg']]);
  expect(plainCheck('Heated to 120 degrees C here.', '转角为 120°')).toContain('不在引文里');
});

it('degrees 后面是别的单位或“自由度”的，不当成角度', () => {
  const read = (s: string) => measures(s).map((q) => `${q.value} ${q.unit}`);
  expect(read('a 3 degree-of-freedom mechanism')).toEqual(['3 1']);
  expect(plainCheck('This is a 3 degree-of-freedom mechanism.', '该机构有 3 个自由度')).toBe('');
  expect(plainCheck('This is a 3 degree-of-freedom mechanism.', '转角为 3°')).toContain('不在引文里');
  for (const s of ['300 degrees Kelvin', '300 degrees K', '5 degrees per minute', '5 degrees/min']) expect(plainCheck(`Set to ${s} here.`, `设为 ${parseInt(s)}°`), s).not.toBe('');
  expect(plainCheck('Set to 120 degrees Centigrade here.', '设为 120 °C')).toBe('');
});

describe('行首的单位不能套用的', () => {
  const rows = 'Property｜Temp, °C｜Brass｜Steel, annealed\nYield strength, MPa｜23｜69｜210';
  const cell = (row: string, statement: string, table = row) => plainCheck(row, statement, {}, 'en', table);
  it('这一列的表头另有单位或条件；材料那一列照常', () => {
    const row = rows.split('\n')[1]!;
    expect(cell(row, '屈服强度为 23 MPa', rows)).not.toBe('');
    expect(cell(row, '黄铜的屈服强度为 69 MPa', rows)).toBe('');
    expect(cell(row, '退火钢的屈服强度为 210 MPa', rows)).toBe('');
  });
  it('名称里写着倍率', () => {
    for (const label of ['Modulus × 10⁻³, MPa', 'Modulus x 10-3 (MPa)', 'Modulus, thousands, MPa']) expect(cell(`${label}｜206｜71`, '弹性模量为 206 MPa'), label).not.toBe('');
  });
  it('min 可能是“最少”', () => {
    expect(cell('Number of teeth, min｜17｜20', '最少齿数为 17 min')).not.toBe('');
  });
});
