import { afterEach, describe, expect, it } from 'vitest';
import { explainLight } from '@mech-design/shared';
import { retryDelay } from '@mech-design/server';
import { checkLibrary, chooseEffective, cleanNumber, crawlFamily, docIdOf, type GetPage, grantStateOf, notMember, readLibrary, rightTypeOf } from '@mech-design/wiki-compiler';
import { type App, sampleApps, Site } from '../patent-site.ts';
import { Copy, FAMILY } from '../library.ts';

describe('专利号', () => {
  it('整理输入', () => {
    expect(['US 10,000,001 B2', 'cn111000001b', 'JPH0623455U', 'JPWO2020000001A1', 'US10000001'].map(cleanNumber)).toEqual(['US10000001B2', 'CN111000001B', 'JPH0623455U', 'JPWO2020000001A1', 'US10000001']);
    expect(['10000001', '../../x', 'US16/A', ''].map(cleanNumber)).toEqual([undefined, undefined, undefined, undefined]);
  });
  it('申请号转为专利编号，日本实用新型不与发明重号', () => {
    expect(['US16/000,001', 'JP2019000001A', 'EP20000001.1A', 'CN202010000001.5A', 'JP6063892U', 'JP6063892A', 'TW105210193U'].map(docIdOf))
      .toEqual(['US16000001', 'JP2019000001', 'EP20000001.1', 'CN202010000001.5', 'JP6063892U', 'JP6063892', 'TW105210193']);
  });
  it('中国申请号的校验位是 X 时保留校验位，只去掉种类字母', () => {
    expect(['CN202010000002.XA', 'CN202010000002.XU', 'CN202010000002.X', 'CN202010000002XA', 'CN202010000002X'].map(docIdOf))
      .toEqual(['CN202010000002.X', 'CN202010000002.X', 'CN202010000002.X', 'CN202010000002X', 'CN202010000002X']);
  });
  it.each([
    ['US20200000001A1', 'published_only', 'invention'], ['US10000001B2', 'granted', 'invention'], ['US5000001A', 'granted', 'invention'],
    ['USD700001S1', 'granted', 'design'], ['CN200000001U', 'granted', 'utility_model'], ['DE202020000001U1', 'granted', 'utility_model'],
    ['JPH0600001U', 'published_only', 'utility_model'], ['JP3200001U', 'granted', 'utility_model'], ['BR112020000001A2', 'unknown', 'invention'],
  ])('%s 是否授权、什么权利', (p, grant, right) => {
    expect([grantStateOf(p), rightTypeOf(p)]).toEqual([grant, right]);
  });
  it('有授权文本就用授权文本，不用检索报告和更正', () => {
    const pick = (...list: string[]) => chooseEffective(list);
    expect(pick('US10000001B2', 'US20200000001A1')).toBe('US10000001B2');
    expect(pick('EP3000001A2', 'EP3000001A3')).toBe('EP3000001A2');
    expect(pick('EP3000001A1', 'EP3000001B1', 'EP3000001B2')).toBe('EP3000001B2');
    // 更正页和美国再审证书没有完整的权利要求；B9 有。德国 C2 是授权文本
    expect(pick('EP3000001B1', 'EP3000001B8')).toBe('EP3000001B1');
    expect(pick('US10000001B2', 'US10000001C1')).toBe('US10000001B2');
    expect(pick('EP3000001B1', 'EP3000001B9')).toBe('EP3000001B9');
    // 异议后修改的 B2 比更正 B1 的 B9 新
    expect(pick('EP3000001B1', 'EP3000001B9', 'EP3000001B2')).toBe('EP3000001B2');
    expect(pick('DE19600001A1', 'DE19600001C2')).toBe('DE19600001C2');
    // 美国 2001 年以前的 B1 是再审证书，之后的是授权文本；日本 C 是登记号；西班牙 R1 是检索报告
    expect(pick('US4000001A', 'US4000001B1')).toBe('US4000001A');
    expect(pick('US20010000001A1', 'US6300001B1')).toBe('US6300001B1');
    expect(pick('JPS6200001B2', 'JP1400001C')).toBe('JPS6200001B2');
    expect(pick('ES2000001A2', 'ES2000001R1')).toBe('ES2000001A2');
    expect(pick('GB2500001A', 'GB202000001D0')).toBe('GB2500001A');
    // 只知道更正页时也已授权，不能用公开文本顶替
    expect(pick('EP3000001A1', 'EP3000001B8')).toBe('EP3000001B8');
  });
  it('译本和国际申请不单独成件；德国 T5 和日本 JPWO 是独立的申请', () => {
    expect(['WO2020000001A1', 'ES2000001T3', 'AT500001E', 'DE112020000001T5', 'JPWO2020000001A1', 'DE602020000001T2', 'DE602020000001D1', 'GB202000001D0', 'HU0800001D0'].map((p) => notMember(p)?.kind)).toEqual(['pct', 'translation', 'translation', undefined, undefined, 'translation', 'translation', 'unpublished', undefined]);
  });
  it('澳大利亚的 A0 只排除临时申请的号码，其他号码和其他国家的 A0 仍单独成件', () => {
    expect(['AU2008900001A0', 'AUPP000001A0'].map((p) => notMember(p)?.reason)).toEqual(Array(2).fill('澳大利亚临时申请，只用作优先权，不公开也不授权'));
    // 年份后第一位 1 是创新专利，2 至 7 是标准申请
    expect(['AU2008100001A0', 'AU2008200001A0', 'AU2008900001A1', 'IL100001A0'].map((p) => notMember(p))).toEqual(Array(4).fill(undefined));
  });
});

/** 直接读虚构站的页面，missing 里的取不到 */
const from = (site: Site, missing: string[] = []): GetPage => async (publication, language, source) => {
  if (source) return null;
  const html = missing.includes(publication) ? undefined : site.page(publication, language);
  return html ? { html, url: `https://example.test/${publication}`, rawFile: `originals/patents/${publication}.html` } : { reason: '取不到', transient: true };
};
const summary = (members: { docId: string; effective: string; outcome: string }[]) => members.map((m) => `${m.docId} ${m.effective} ${m.outcome}`).sort();

describe('查找家族', () => {
  const ALL = [
    'CN202010000001.5 CN111000001B complete', 'CN202110000002.6 CN222000002B complete', 'DE102020000001.2 DE102020000001B4 complete',
    'EP20000001.1 EP3000001B1 complete', 'JP2019000001 JP7000001B2 complete', 'US16000001 US10000001B2 complete',
  ];
  it.each(['US10000001B2', 'US20200000001A1', 'US10000001', 'CN222000002B', 'WO2020000001A1'])('从 %s 出发都列出整个家族，用授权文本', async (start) => {
    const site = new Site(sampleApps());
    const crawl = await crawlFamily(start, from(site));
    expect(summary(crawl.members)).toEqual(ALL);
    expect(crawl.excluded.map((e) => e.publication).sort()).toEqual(['ES2000001T3', 'WO2020000001A1']);
    expect(crawl.relations.get('CN202110000002.6')).toEqual([{ parent: 'CN202010000001.5', type: 'division' }]);
  });
  it('一件取不到时其余照常；申请号从其他页面找，找不到就暂用公开号', async () => {
    const crawl = await crawlFamily('US10000001B2', from(new Site(sampleApps()), ['JP2020000001A', 'JP7000001B2', 'DE102020000001A1', 'DE102020000001B4']));
    expect(summary(crawl.members)).toEqual([...ALL.filter((x) => !/^(?:JP|DE)/.test(x)), 'DE102020000001B4 DE102020000001B4 not_fetched', 'JP2019000001 JP7000001B2 not_fetched', 'JP2020000001A JP2020000001A not_fetched'].sort());
  });
  it('授权文本取不到时算没取到，不拿公开文本顶替', async () => {
    const crawl = await crawlFamily('US10000001B2', from(new Site(sampleApps()), ['CN111000001B']));
    const m = crawl.members.find((x) => x.docId === 'CN202010000001.5')!;
    expect([m.effective, m.outcome, m.text]).toEqual(['CN111000001B', 'not_fetched', undefined]);
  });
  it.each([['都取得到', [], 'CN111000001B complete'], ['授权文本取不到', ['CN111000001B'], 'CN111000001B not_fetched']])('公开文本和授权文本的页面各自只列自己时并成一件，不用公开文本顶替：%s', async (_, missing, expected) => {
    const site = new Site([
      { application: 'US16/000,001', publications: ['US10000001B2'] }, { application: 'CN202010000001.5A', publications: ['CN111000001A'] }, { application: 'CN202010000001.5A', publications: ['CN111000001B'] },
    ]);
    const members = (await crawlFamily('US10000001B2', from(site, missing))).members.filter((m) => m.docId.startsWith('CN'));
    expect(summary(members)).toEqual([`CN202010000001.5 ${expected}`]);
    expect(members[0]!.publications.sort()).toEqual(['CN111000001A', 'CN111000001B']);
  });
  it('页面漏列授权文本、只列出再审证书时算没取到，不拿证书拆解', async () => {
    const site = new Site([{ application: 'US16/000,001', publications: ['US20200000001A1', 'US10000001C1'] }]);
    expect(summary((await crawlFamily('US20200000001A1', from(site))).members)).toEqual(['US16000001 US10000001C1 not_fetched']);
  });
  it.each([['别国的', 0, 'EP3000001A1'], ['同一国另一件的', 2, 'CN111000001A']])('页面误列%s公开号时各自成件，并给出提示', async (_, i, wrong) => {
    const site = new Site(sampleApps());
    site.apps[i]!.publications.unshift(wrong);
    const crawl = await crawlFamily('US10000001B2', from(site));
    expect(summary(crawl.members)).toEqual(ALL);
    expect(crawl.misplaced).toEqual([wrong]);
    expect(crawl.members.filter((m) => m.publications.includes(wrong))).toHaveLength(1);
  });
  it('外观设计只有译文时不留译文，标明不全；本来就没有说明书的算取全', async () => {
    const page = (description: string) => `<dd itemprop="publicationNumber">MY1000001S</dd><dd itemprop="applicationNumber">MY1000001</dd>${description}`;
    const read = async (description: string) => (await crawlFamily('MY1000001S', async (_p, _l, source) => (source ? null : { html: page(description), url: 'u', rawFile: 'r' }))).members[0]!;
    const translated = await read('<section itemprop="description"><aside><span itemprop="translatedLanguage">Malay</span></aside><div itemprop="content">Translated only.</div></section>');
    expect([translated.outcome, translated.text!.description, translated.text!.description_incomplete]).toEqual(['no_description', '', true]);
    expect((await read('')).outcome).toBe('complete');
  });
  it('输入的那一件取不到就报错', async () => {
    await expect(crawlFamily('US10000001B2', from(new Site(sampleApps()), ['US10000001B2']))).rejects.toThrow('列不出家族');
  });
  it('说明书不全时换语言页面补取；补不全的标明，且不留译文', async () => {
    const site = new Site(sampleApps());
    site.partial.add('DE102020000001B4');
    const m = (await crawlFamily('US10000001B2', from(site))).members.find((x) => x.docId.startsWith('DE'))!;
    expect(m.outcome).toBe('no_description');
    expect(m.text!.claims).toHaveLength(2);
    expect(m.text!.description_incomplete).toBe(true);
    expect(m.text!.description).toContain('Der Stift wird');
    expect(m.text!.description).not.toContain('only translated');
  });
  it('母案没有公开、是临时申请或国际申请时注明', async () => {
    const parent = async (p: App['parent']) => {
      const site = new Site([{ application: 'US16/000,009', publications: ['US10000009B2'], parent: p! }]);
      return (await crawlFamily('US10000009B2', from(site))).relations.get('US16000009');
    };
    expect(await parent(['US62/000,001', null, 'Continuation'])).toEqual([{ parent: 'US62000001', type: 'continuation', outside_family: 'provisional' }]);
    expect(await parent(['PCT/US2019/000001', null, 'Continuation'])).toMatchObject([{ outside_family: 'pct' }]);
    expect(await parent(['US15/000,001', null, 'Continuation-In-Part'])).toEqual([{ parent: 'US15000001', type: 'continuation_in_part', outside_family: 'unpublished' }]);
  });
  it('只登记了申请的：匈牙利的列为成员，公开后并成一件；英国的和澳大利亚临时申请不收入', async () => {
    const hu: App = { application: 'HU0800001A', publications: ['HU0800001D0'] };
    const site = new Site([...sampleApps(), hu, { application: 'GBGB2000001.1A', publications: ['GB202000001D0'] }, { application: 'AU2019900001A', publications: ['AU2019900001A0'] }]);
    const crawl = await crawlFamily('US10000001B2', from(site));
    expect(summary(crawl.members)).toEqual([...ALL, 'HU0800001 HU0800001D0 not_fetched'].sort());
    expect(crawl.excluded.map((e) => e.publication)).toEqual(expect.arrayContaining(['GB202000001D0', 'AU2019900001A0']));
    hu.publications.push('HUP0800001A1');
    expect(summary((await crawlFamily('US10000001B2', from(site))).members)).toEqual([...ALL, 'HU0800001 HUP0800001A1 complete'].sort());
  });
  it('只共用优先权的不收入，但要列出来', async () => {
    const apps = sampleApps();
    apps[1]!.priority = ['US16/999,999', 'US10999999B2'];
    expect((await crawlFamily('US10000001B2', from(new Site(apps)))).sharedPriority).toEqual(['US10999999B2']);
  });
});

describe('没取到原文的记录', () => {
  let copy: Copy | undefined;
  afterEach(() => copy?.dispose());
  const errors = (change: (c: Copy) => void) => {
    copy?.dispose();
    copy = new Copy();
    change(copy);
    return checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'error').map((i) => i.message).join('\n');
  };
  const CN = `${FAMILY}/CN209000000005`;
  const blank = (state: string) => (d: any) => {
    Object.assign(d, { parse_state: state, total_claims_count: 0, independent_claim_numbers: [], cross_reference_claim_numbers: [], to_confirm_claim_numbers: [], independent_claims: [] });
    if (state === 'not_fetched') delete d.raw_file;
  };
  it('可以没有全文和原件', () => {
    expect(errors((c) => c.edit(`${CN}.yaml`, blank('not_fetched')).remove(`${CN}.text.json`))).toBe('');
    expect(errors((c) => c.edit(`${CN}.yaml`, blank('failed')).remove(`${CN}.text.json`))).toBe('');
  });
  it('与全文文件矛盾时报错', () => {
    expect(errors((c) => c.edit(`${CN}.yaml`, blank('not_fetched')))).toContain('却有全文文件');
    expect(errors((c) => c.edit(`${CN}.yaml`, blank('not_split')).remove(`${CN}.text.json`))).toContain('可以没有全文');
  });
  it('取到了却没写原件、原件路径跳出目录时报错', () => {
    expect(errors((c) => c.edit(`${CN}.yaml`, (d) => { delete d.raw_file; }))).toContain('没有写明原件');
    expect(errors((c) => c.edit(`${CN}.yaml`, (d) => { d.raw_file = 'domains/../../x'; }))).toContain('不能含');
  });
  it('清单里有却没有记录时报错', () => {
    expect(errors((c) => c.edit(`${FAMILY}/family.yaml`, (d) => { d.members.push('JP2019000001'); }))).toContain('成员 JP2019000001 没有可用的记录文件');
  });
  it('一律黄灯，写明原因；查册失效的仍是白灯', () => {
    const right = { publicSourceStatus: 'GRANTED_ACTIVE', officialRegisterVerified: false, statusLight: 'RED' } as const;
    expect(explainLight({ parseState: 'not_fetched' }, right)).toEqual({ light: 'YELLOW', reason: '未取到原文' });
    expect(explainLight({ parseState: 'not_fetched' }, { ...right, officialRegisterVerified: true, statusLight: 'WHITE' }).light).toBe('WHITE');
  });
});

it('重试间隔越来越长，页面上没有的隔天再看', () => {
  expect([1, 2, 3, 4, 9].map((n) => retryDelay(n, true) / 60)).toEqual([10, 60, 360, 1440, 1440]);
  expect([1, 2, 5].map((n) => retryDelay(n, false) / 86_400)).toEqual([1, 7, 7]);
});
