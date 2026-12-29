import { describe, expect, it } from 'vitest';
import {
  formatFromName, ManualKnowledgeCreate, parsePatentList, PatentListImport, UPLOAD_MAX_BYTES, UploadCreate, UploadProcess,
} from '@mech-design/shared';
import { extractText, parsePlainPatent, verifyFileBytes } from '@mech-design/wiki-compiler';
import { buildTestPdf } from '../pdf.ts';

describe('上传、清单和录入的契约校验', () => {
  it('识别支持的文件格式并拒绝不支持的扩展名', () => {
    expect(formatFromName('handbook.pdf')).toBe('pdf');
    expect(formatFromName('PAGE.HTML')).toBe('html');
    expect(formatFromName('page.htm')).toBe('html');
    expect(formatFromName('notes.txt')).toBe('txt');
    expect(formatFromName('photo.png')).toBeNull();
    expect(formatFromName('doc.docx')).toBeNull();
    expect(formatFromName('archive.zip')).toBeNull();
    expect(formatFromName('noext')).toBeNull();
  });

  it('重新处理的范围：不写的只重试没有处理的页，写错的拒绝', () => {
    expect(UploadProcess.parse({})).toEqual({ redo: 'failed' });
    expect(UploadProcess.safeParse({ redo: 'everything' }).success).toBe(false);
    expect(UploadProcess.safeParse({ pages: [1] }).success).toBe(false);
  });

  it('校验文件字节内容：拒绝空文件、超限、假 PDF 和二进制文本', () => {
    expect(() => verifyFileBytes('txt', Buffer.from('hello'))).not.toThrow();
    expect(() => verifyFileBytes('pdf', buildTestPdf(['Hello']))).not.toThrow();
    expect(() => verifyFileBytes('txt', Buffer.alloc(0))).toThrow('为空');
    expect(() => verifyFileBytes('txt', Buffer.alloc(UPLOAD_MAX_BYTES + 1, 65))).toThrow('上限');
    expect(() => verifyFileBytes('pdf', Buffer.from('not a pdf file'))).toThrow('不是有效的 PDF');
    expect(() => verifyFileBytes('txt', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]))).toThrow('不是有效的 TXT');
    expect(() => verifyFileBytes('html', Buffer.from([0xff, 0xfe, 0x80]))).toThrow('UTF-8');
  });

  it('UploadCreate 拦截缺必填项、不支持格式与错误链接', () => {
    const ok = UploadCreate.safeParse({
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'guide.pdf',
      contentBase64: Buffer.from('%PDF-1.4').toString('base64'),
      title: '铰链设计手册',
      authorOrPublisher: '示例出版社',
      edition: '2025',
    });
    expect(ok.success).toBe(true);

    // 厂商资料允许只登记链接
    expect(
      UploadCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'product_literature',
        title: '厂商样册',
        authorOrPublisher: '某厂',
        edition: '2025',
        url: 'https://vendor.example.test/catalog',
      }).success,
    ).toBe(true);

    // 非厂商资料不传文件报错
    expect(
      UploadCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'handbook',
        title: '手册',
        authorOrPublisher: '作者',
        edition: '2025',
        url: 'https://vendor.example.test/book',
      }).success,
    ).toBe(false);

    // 格式不支持报错
    const badFormat = UploadCreate.safeParse({
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'drawing.png',
      contentBase64: 'AAAA',
      title: '图纸',
      authorOrPublisher: '作者',
      edition: '2025',
    });
    expect(badFormat.success).toBe(false);
    expect(badFormat.error?.issues[0]?.message).toContain('不支持这种文件格式');

    // 专利原件缺专利号或选通用报错
    expect(
      UploadCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'patent',
        fileName: 'p.txt',
        contentBase64: 'YQ==',
      }).success,
    ).toBe(false);
    expect(
      UploadCreate.safeParse({
        domain: 'common',
        kind: 'patent',
        fileName: 'p.txt',
        contentBase64: 'YQ==',
        publication: 'US10000001B2',
      }).success,
    ).toBe(false);

    // 链接协议不对报错
    expect(
      UploadCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'handbook',
        fileName: 'a.txt',
        contentBase64: 'YQ==',
        title: 't',
        authorOrPublisher: 'a',
        edition: '1',
        url: 'ftp://example.com/a',
      }).success,
    ).toBe(false);
  });

  it('parsePatentList 与 PatentListImport 解析混合分隔符并拒绝非法项', () => {
    const parsed = parsePatentList('\uFEFF"US10000001B2", jp6600001b2;\nUS10000001B2\tEP-3245868-B1');
    expect(parsed).toEqual({ numbers: ['US10000001B2', 'JP6600001B2', 'EP3245868B1'], invalid: [] });

    const withBad = parsePatentList('US10000001B2, NOT_A_PATENT, 12345');
    expect(withBad.numbers).toEqual(['US10000001B2']);
    expect(withBad.invalid).toEqual(['NOT_A_PATENT', '12345']);

    expect(PatentListImport.safeParse({ domain: 'common', numbers: 'US10000001B2', query: 'q' }).success).toBe(false);
    expect(PatentListImport.safeParse({ domain: 'demo-hinge', numbers: 'US10000001B2', query: '' }).success).toBe(false);
  });

  it('ManualKnowledgeCreate 校验必填项、定量单位和失效模式规则', () => {
    expect(
      ManualKnowledgeCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'baseline',
        statement: '销轴长径比不大于 8',
        conditions: '常规铰链',
        value: 8,
        unit: '1',
        metric: 'pin_length_ratio',
        sourceRef: 'REF-001',
        sourceAnchor: '12',
      }).success,
    ).toBe(true);

    // 有数值缺单位或不在单位表报错
    expect(
      ManualKnowledgeCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'baseline',
        statement: '结论',
        conditions: '条件',
        value: 8,
        metric: 'm',
        sourceRef: 'REF-001',
      }).success,
    ).toBe(false);
    expect(
      ManualKnowledgeCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'baseline',
        statement: '结论',
        conditions: '条件',
        value: 8,
        unit: 'bananas',
        metric: 'm',
        sourceRef: 'REF-001',
      }).success,
    ).toBe(false);

    // 硬度须写标度
    const hard = { domain: 'demo-hinge', kind: 'baseline', statement: '销轴表面硬度不低于 58 HRC', conditions: '常规铰链', value: 58, metric: '表面硬度', sourceRef: 'REF-001', sourceAnchor: '12' };
    expect(['HRC', 'HV', 'HBW', 'HRA', 'HRB', 'HB', 'HR', undefined].map((unit) => ManualKnowledgeCreate.safeParse({ ...hard, unit }).success)).toEqual([true, true, true, true, true, true, false, false]);

    // 填单位不填数值报错
    expect(
      ManualKnowledgeCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'baseline',
        statement: '结论',
        conditions: '条件',
        unit: 'mm',
        sourceRef: 'REF-001',
      }).success,
    ).toBe(false);

    // 失效模式缺部位或对应措施报错
    expect(
      ManualKnowledgeCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'failure_mode',
        statement: '卡滞',
        conditions: '高湿',
        sourceRef: 'US16000001',
      }).success,
    ).toBe(false);

    // 来源编号含 # 报错
    expect(
      ManualKnowledgeCreate.safeParse({
        domain: 'demo-hinge',
        kind: 'mechanism',
        statement: '结论',
        conditions: '条件',
        sourceRef: 'REF-001#12',
      }).success,
    ).toBe(false);
  });
});

describe('文本提取与纯文本专利解析', () => {
  it('从文字版 PDF 和普通 HTML 提取文本并解析英文专利', async () => {
    const pdf = buildTestPdf([
      'Damped Hinge Assembly\nClaims\n1. A hinge comprising a first leaf, a second leaf, and a damping sleeve around a pin.\n2. The hinge of claim 1, wherein the sleeve is made of elastomer.',
      'Description\nThe damping sleeve slows the rotation of the leaves by friction.',
    ]);
    const extracted = await extractText('pdf', pdf);
    expect(extracted.pages).toHaveLength(2);
    expect(extracted.text).toContain('damping sleeve');

    const parsed = parsePlainPatent(extracted.text, 'US19000001', 'US11000001B2');
    expect(parsed.outcome).toBe('complete');
    expect(parsed.language).toBe('en');
    expect(parsed.title).toBe('Damped Hinge Assembly');
    expect(parsed.text.claims.map((c) => [c.claim_no, c.kind, c.refers_to])).toEqual([
      [1, 'independent', []],
      [2, 'dependent', [1]],
    ]);
    expect(parsed.text.description).toContain('friction');

    const html = await extractText(
      'html',
      Buffer.from('<html><head><style>body{color:black}</style><script>alert(1)</script></head><body><h1>Hinge</h1><p>Claims</p><p>1. A hinge having a pin.</p></body></html>'),
    );
    expect(html.text).not.toContain('alert(1)');
    expect(html.text).toContain('1. A hinge having a pin.');

    // 专利页夹在句子里的标签不断行
    const claim = await extractText('html', Buffer.from('<claim>2. The hinge of <claim-ref>claim 1</claim-ref>, wherein the pin <figref>12</figref> is steel.</claim>'));
    expect(claim.text).toBe('2. The hinge of claim 1, wherein the pin 12 is steel.');
  });

  it('无文字层的空白 PDF 提取为空', async () => {
    const emptyPdf = buildTestPdf(['']);
    const extracted = await extractText('pdf', emptyPdf);
    expect(extracted.text).toBe('');
  });

  it('解析日文专利纯文本并在缺少说明书时标为说明书不全', () => {
    const jpText = [
      '特許請求の範囲',
      '【請求項１】第１葉板と、第２葉板と、これらを連結するピンとを備える蝶番。',
      '【請求項２】請求項１に記載の蝶番において、ピンに減衰スリーブを有する蝶番。',
    ].join('\n');
    const parsed = parsePlainPatent(jpText, 'JP2019000001', 'JP6600001B2');
    expect(parsed.outcome).toBe('no_description');
    expect(parsed.language).toBe('ja');
    expect(parsed.text.description_incomplete).toBe(true);
    expect(parsed.text.claims.map((c) => [c.claim_no, c.kind, c.refers_to])).toEqual([
      [1, 'independent', []],
      [2, 'dependent', [1]],
    ]);
  });

  it('纯文本专利缺权利要求编号、无权利要求或语种不符时判为解析失败', () => {
    const missing = parsePlainPatent('Claims\n1. A hinge with a pin.\n3. The hinge of claim 1.', 'US1', 'US11000001B2');
    expect(missing.outcome).toBe('failed');
    expect(missing.problems.join('；')).toContain('缺少权利要求 2');

    const noClaims = parsePlainPatent('Description\nThis document only describes background.', 'US1', 'US11000001B2');
    expect(noClaims.outcome).toBe('failed');
    expect(noClaims.problems.join('；')).toContain('没有识别出权利要求');

    const wrongLang = parsePlainPatent('Claims\n1. A hinge with a pin.', 'CN1', 'CN110000001B');
    expect(wrongLang.outcome).toBe('failed');
    expect(wrongLang.problems.join('；')).toContain('机器翻译');
  });
});
