import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, getTodo, hasPgroonga, migrateAll, reserveFetch, withFetchLock } from '@mech-design/server';
import { importLibrary, readLibrary } from '@mech-design/wiki-compiler';
import { fetchFamily, retryMissing } from '../held.ts';
import { Copy, DOMAIN } from '../library.ts';
import { sampleApps, Site } from '../patent-site.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let site: Site;
let waits: number[];
let sourceId: number;

beforeAll(async () => {
  const withoutSearch = !(await hasPgroonga(admin.db));
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch, collection: true });
});
afterAll(async () => {
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});
beforeEach(async () => {
  await db.execute(sql`truncate review_items, data_sources, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, pending_fetches restart identity cascade`);
  const [source] = await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 2, state: 'enabled' }).returning();
  sourceId = source!.id;
  copy = new Copy();
  site = new Site(sampleApps());
  waits = [];
});
afterEach(() => copy.disposeFresh());

const options = () => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async (ms: number) => void waits.push(ms) } });
const place = { domain: 'demo-hinge', slots: ['pin_joint'] };
const DIR = `${DOMAIN}/records/patents/FAM-US16000001`;
const record = (id: string) => parse(readFileSync(copy.path(`${DIR}/${id}.yaml`), 'utf8'));
const portal = async (id: string) => {
  await importLibrary(db, readLibrary(copy.root));
  const app = signedIn(buildApp({ db }), db);
  try {
    return (await app.inject({ url: `/api/patents/${id}` })).json<Api['patent']>();
  } finally {
    await app.close();
  }
};
const down = () => new Response('', { status: 500 });

it('一件取不到，其余照常发布；重试成功后更新，并接着查找它带出的成员', async () => {
  for (const p of ['CN111000001A', 'CN111000001B']) site.broken.set(p, down);
  // 分案只从母案的页面能找到
  const { crawl, state } = await fetchFamily('US10000001B2', options(), place);
  expect([state, crawl.members.length]).toEqual(['done', 5]);
  expect(record('CN111000001B')).toMatchObject({ parse_state: 'not_fetched', total_claims_count: 0 });
  expect(record('CN111000001B').raw_file).toBeUndefined();
  let page = await portal('CN111000001B');
  expect(page.rights).toMatchObject([{ light: 'YELLOW', reason: '未取到原文' }]);
  expect(page.members).toHaveLength(5);
  expect((await portal('US16000001')).claims).toHaveLength(2);

  const [pending] = await db.select().from(c.pendingFetches);
  expect([pending!.publication, pending!.failures, pending!.reason]).toEqual(['CN111000001B', 1, '对方返回错误 500']);
  const log = await db.select().from(c.fetchAttempts).where(eq(c.fetchAttempts.publication, 'CN111000001B'));
  // 中文页、英文页各试 1 次加重试 2 次
  expect(log.map((l) => [l.ok, l.httpStatus])).toEqual(Array(6).fill([false, 500]));

  // 没到时间不重试
  expect(await retryMissing(options())).toEqual([]);
  site.broken.clear();
  await db.update(c.pendingFetches).set({ nextTryAt: sql`now()` });
  const [result] = await retryMissing(options());
  expect(result!.members.map((m) => m.docId)).toEqual(['CN202010000001.5', 'CN202110000002.6']);
  expect(existsSync(copy.path(`${DIR}/CN111000001B.yaml`))).toBe(false);
  expect(parse(readFileSync(copy.path(`${DIR}/family.yaml`), 'utf8')).members).toEqual(expect.arrayContaining(['CN202010000001.5', 'CN202110000002.6']));
  page = await portal('CN202010000001.5');
  expect(page.rights).toMatchObject([{ light: 'YELLOW', reason: '已授权，未拆解' }]);
  expect(await db.select().from(c.pendingFetches)).toEqual([]);
});

it('公开文本和授权文本都取不到时暂列两条，取到后并成一条', async () => {
  for (const p of ['JP2020000001A', 'JP7000001B2']) site.broken.set(p, down);
  await fetchFamily('US10000001B2', options(), place);
  expect([record('JP2019000001').parse_state, record('JP2020000001A').parse_state]).toEqual(['not_fetched', 'not_fetched']);
  site.broken.delete('JP2020000001A');
  await retryMissing(options(), true);
  expect(record('JP2019000001')).toMatchObject({ effective_publication: 'JP7000001B2', parse_state: 'not_fetched', publications: expect.arrayContaining(['JP2020000001A', 'JP7000001B2']) });
  expect(existsSync(copy.path(`${DIR}/JP2020000001A.yaml`))).toBe(false);
  site.broken.clear();
  await retryMissing(options(), true);
  expect(record('JP2019000001').parse_state).toBe('not_split');
});

it('新家族没有指明部位时只列出成员，不写入；再次运行不重新抓取', async () => {
  const first = await fetchFamily('US10000001B2', options());
  expect([first.state, first.crawl.members.length, existsSync(copy.path(DIR))]).toEqual(['needs_slots', 6, false]);
  expect(first.notes.join('\n')).toMatch(/WO2020000001A1：国际申请/);
  const asked = site.asked.length;
  await fetchFamily('US10000001B2', options(), place);
  expect(site.asked).toHaveLength(asked);
  expect(record('US16000001').domain_slots).toEqual({ 'demo-hinge': ['pin_joint'] });
  // 原件先前放在 common，路径要对得上
  expect(existsSync(copy.path(record('US16000001').raw_file))).toBe(true);
  expect(readLibrary(copy.root).issues).toEqual([]);
  await expect(fetchFamily('US10000001B2', options(), { domain: 'demo-hinge', slots: ['nope'] })).rejects.toThrow('没有部位 nope');
});

it('法律状态只按公开源写，不写白灯；欧洲专利不把总状态当作各国状态', async () => {
  await fetchFamily('US10000001B2', options(), place);
  const right = (id: string) => record(id).rights.map((r: any) => [r.countries.join(), r.public_source_status, r.status_light]);
  expect(right('US16000001')).toEqual([['US', 'GRANTED_ACTIVE', 'RED']]);
  expect(right('JP2019000001')).toEqual([['JP', 'INACTIVE_REPORTED', 'YELLOW']]);
  expect(right('EP20000001.1')).toEqual([['OTHERS', 'UNKNOWN', 'YELLOW']]);
});

it('说明书不全时权利要求照常发布并标明，补到后保留拆好的要件', async () => {
  site.partial.add('DE102020000001B4');
  await fetchFamily('US10000001B2', options(), place);
  let page = await portal('DE102020000001.2');
  expect([page.patent.descriptionComplete, page.claims.length]).toEqual([false, 2]);
  copy.edit(`${DIR}/DE102020000001.2.yaml`, (d) => {
    d.parse_state = 'elements_done';
    d.independent_claims = [{ claim_no: 1, elements: [{ id: 'DE-1', source_clause_quote: 'Scharnier mit zwei Platten und einem Stift.', feature: '两片页板和销轴', structure_terms: ['two_leaves'] }] }];
  });
  site.partial.clear();
  await retryMissing(options(), true);
  page = await portal('DE102020000001.2');
  expect([page.patent.descriptionComplete, page.claims[0]!.elements?.length]).toEqual([true, 1]);
});

it('再次抓取不改动人工写的内容；换成授权文本后要重新拆解', async () => {
  const cn = site.apps[1]!;
  cn.publications = ['CN111000001A'];
  site.apps[2]!.parent![1] = 'CN111000001A';
  await fetchFamily('US10000001B2', options(), place);
  expect(record('CN202010000001.5')).toMatchObject({ grant_state: 'published_only', rights: [{ public_source_status: 'PENDING' }] });
  const human = { rights: [{ countries: ['US'], public_source_status: 'INACTIVE_REPORTED', official_register_verified: true, status_light: 'WHITE', checked_by: '甲', checked_on: '2026-12-01' }] };
  copy.edit(`${DIR}/US16000001.yaml`, (d) => Object.assign(d, human));
  const before = readFileSync(copy.path(`${DIR}/US16000001.yaml`), 'utf8');
  cn.publications = ['CN111000001A', 'CN111000001B'];
  await db.delete(c.rawFiles);
  const again = await fetchFamily('CN111000001A', options());
  expect(again.familyId).toBe('FAM-US16000001');
  expect(readFileSync(copy.path(`${DIR}/US16000001.yaml`), 'utf8')).toBe(before);
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001B', grant_state: 'granted', parse_state: 'not_split', rights: [{ status_light: 'RED' }] });
});

it('授权以前查过册的，有了授权文本后不再是白灯，须重新查册；取到之前查的也作废，知道有授权文本之后查的保留', async () => {
  const cn = site.apps[1]!;
  cn.publications = ['CN111000001A'];
  site.apps[2]!.parent![1] = 'CN111000001A';
  await fetchFamily('US10000001B2', options(), place);
  const file = `${DIR}/CN202010000001.5.yaml`;
  const lapsed = { official_register_verified: true, status_light: 'WHITE', checked_by: '甲', checked_on: '2026-12-01', register_name: '示例', query_ref: '1' };
  copy.edit(file, (d) => Object.assign(d.rights[0], lapsed));
  cn.publications = ['CN111000001A', 'CN111000001B'];
  const refetch = async () => {
    await db.delete(c.rawFiles);
    await fetchFamily('US10000001B2', options());
    const { rights } = record('CN202010000001.5');
    return rights[0]!;
  };
  // 授权文本还没有取到
  site.broken.set('CN111000001B', down);
  copy.edit(file, (d) => { d.parse_state = 'elements_done'; d.independent_claims = [{ claim_no: 1, elements: [{ id: 'CN-1', source_clause_quote: record('CN202010000001.5') && JSON.parse(readFileSync(copy.path(`${DIR}/CN202010000001.5.text.json`), 'utf8')).claims[0].text, feature: '示例', structure_terms: ['two_leaves'] }] }]; });
  const waiting = await refetch();
  expect(waiting).toMatchObject({ official_register_verified: false, status_light: 'YELLOW', note: expect.stringContaining('须重新查册') });
  expect(waiting).not.toHaveProperty('checked_by');
  // 知道已经授权以后查的，又出现另一份授权文本、取到授权文本后都保留
  const active = { ...lapsed, status_light: 'RED' };
  copy.edit(file, (d) => Object.assign(d.rights[0], active));
  cn.publications.push('CN111000001C');
  site.broken.set('CN111000001C', down);
  expect(await refetch()).toMatchObject({ status_light: 'RED', checked_by: '甲' });
  site.broken.clear();
  const kept = await refetch();
  expect(kept).toMatchObject({ status_light: 'RED', checked_by: '甲', query_ref: '1' });
  expect(kept.note).not.toMatch(/还没有换用|须重新查册/);
  expect(record('CN202010000001.5')).toMatchObject({ grant_state: 'granted' });
});

it('作废后没有重新查册的一直列入待查册，换用授权文本后也在；欧洲专利只列查过的国家', async () => {
  const [cn, ep] = [site.apps[1]!, site.apps.find((a) => a.application === 'EP20000001.1A')!];
  cn.publications = ['CN111000001A'];
  site.apps[2]!.parent![1] = 'CN111000001A';
  ep.publications = ['EP3000001A1'];
  await fetchFamily('US10000001B2', options(), place);
  const lapsed = { official_register_verified: true, status_light: 'WHITE', checked_by: '甲', checked_on: '2026-12-01', register_name: '示例', query_ref: '1' };
  copy.edit(`${DIR}/CN202010000001.5.yaml`, (d) => { Object.assign(d.rights[0], lapsed); d.parse_state = 'elements_done'; d.independent_claims = [{ claim_no: 1, elements: [{ id: 'CN-1', source_clause_quote: JSON.parse(readFileSync(copy.path(`${DIR}/CN202010000001.5.text.json`), 'utf8')).claims[0].text, feature: '示例', structure_terms: ['two_leaves'] }] }]; });
  copy.edit(`${DIR}/EP20000001.1.yaml`, (d) => { d.rights.unshift({ ...d.rights[0], ...lapsed, countries: ['DE'] }); });
  const due = async () => {
    await importLibrary(db, readLibrary(copy.root));
    return (await getTodo(db, '2026-12-28')).rechecks.map((r) => [r.docId, r.countries]);
  };
  const refetch = async () => {
    await db.delete(c.rawFiles);
    return fetchFamily('US10000001B2', options());
  };
  expect(await due()).toEqual([]);
  cn.publications.push('CN111000001B');
  ep.publications.push('EP3000001B1');
  site.broken.set('CN111000001B', down);
  const both = [['CN202010000001.5', ['CN']], ['EP20000001.1', ['DE']]];
  expect((await refetch()).notes.join()).toContain('CN202010000001.5 已经授权，授权以前在中国的查册不再有效');
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001A' });
  expect(await due()).toEqual(both);
  site.broken.clear();
  await refetch();
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001B' });
  expect(await due()).toEqual(both);
  expect(record('EP20000001.1').rights.map((r: { countries: string[]; note: string }) => [r.countries, r.note.includes('须重新查册')])).toEqual([[['DE'], true], [['OTHERS'], false]]);
  expect((await refetch()).notes.join()).not.toContain('授权以前');
  expect(await due()).toEqual(both);
});

it('授权文本直接取到时，以前的查册同样作废', async () => {
  const cn = site.apps[1]!;
  cn.publications = ['CN111000001A'];
  site.apps[2]!.parent![1] = 'CN111000001A';
  await fetchFamily('US10000001B2', options(), place);
  copy.edit(`${DIR}/CN202010000001.5.yaml`, (d) => Object.assign(d.rights[0], { official_register_verified: true, status_light: 'WHITE', checked_by: '甲', checked_on: '2026-12-01' }));
  cn.publications = ['CN111000001A', 'CN111000001B'];
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(record('CN202010000001.5')).toMatchObject({ grant_state: 'granted', rights: [{ status_light: 'RED', official_register_verified: false, note: expect.stringMatching(/^公开源标为 .*须重新查册$/) }] });
});

it('补写已有记录时只动变化的字段，注释和排版不变', async () => {
  await fetchFamily('US10000001B2', options(), place);
  const file = copy.path(`${DIR}/US16000001.yaml`);
  const lines = readFileSync(file, 'utf8').replace(/publications:\n(?: +- .*\n)+/, 'publications: ["US10000001B2"]    # 文本\n').replace('doc_id: ', 'doc_id:   ');
  writeFileSync(file, lines);
  await fetchFamily('US10000001B2', options());
  expect(readFileSync(file, 'utf8')).toBe(lines.replace('["US10000001B2"]', '["US10000001B2", "US20200000001A1"]'));
});

it.each([['公开文本取得到', false], ['公开文本也取不到', true]])('页面漏列授权文本时保留已有的授权文本：%s', async (_, broken) => {
  await fetchFamily('US10000001B2', options(), place);
  const files = () => ['yaml', 'text.json'].map((x) => readFileSync(copy.path(`${DIR}/CN202010000001.5.${x}`), 'utf8'));
  const before = files();
  site.apps[1]!.publications = ['CN111000001A'];
  if (broken) site.broken.set('CN111000001A', down);
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(files()).toEqual(before);
});

it('按间隔排队；对方要求放慢时整个数据源暂停，不再请求', async () => {
  const turns = await Promise.all([1, 2, 3].map(() => reserveFetch(db, sourceId)));
  const ms = turns.map((t) => ('waitMs' in t ? t.waitMs : NaN)).sort((a, b) => a - b);
  expect(ms[0]).toBeLessThan(1000);
  expect(ms[1]).toBeGreaterThan(4000);
  expect(ms[2]).toBeGreaterThan(9000);

  site.broken.set('JP7000001B2', () => new Response('', { status: 429, headers: { 'retry-after': '600' } }));
  const { crawl } = await fetchFamily('US10000001B2', options(), place);
  expect(crawl.members.filter((m) => m.outcome === 'not_fetched').length).toBeGreaterThan(1);
  expect(site.asked.at(-1)).toBe('JP7000001B2/ja');
  const [source] = await db.select().from(c.dataSources);
  expect(source!.pausedUntil!.getTime() - Date.now()).toBeGreaterThan(500_000);
  expect(waits.some((w) => w > 4000)).toBe(true);
});

it('停用的数据源不抓取；同时只能有一个抓取；坏记录不会写入', async () => {
  await withFetchLock(db, () => expect(fetchFamily('US10000001B2', options(), place)).rejects.toThrow('正在抓取或改动记录'));
  copy.edit(`${DOMAIN}/records/patents/FAM-DEMO/family.yaml`, (d) => d.members.push('JP1'));
  await expect(fetchFamily('US10000001B2', options(), place)).rejects.toThrow('现有记录有');
  copy.edit(`${DOMAIN}/records/patents/FAM-DEMO/family.yaml`, (d) => d.members.pop());
  await db.update(c.dataSources).set({ state: 'disabled' });
  await expect(fetchFamily('US10000001B2', options(), place)).rejects.toThrow('没有启用的数据源');
  expect(site.asked).toEqual([]);
});

it('内容没变时原件不重复保存', async () => {
  await fetchFamily('US10000001B2', options(), place);
  const files = () => readdirSync(copy.path(`${DOMAIN}/raw/patents`)).filter((f) => f.endsWith('.html')).length;
  const count = files();
  await db.update(c.rawFiles).set({ checkedAt: sql`now() - interval '2 days'` });
  const asked = site.asked.length;
  await fetchFamily('US10000001B2', options());
  expect(site.asked.length).toBeGreaterThan(asked);
  expect(files()).toBe(count);
});

/** 把欧洲那件的要件拆好 */
const split = (id: string, quote: string) => copy.edit(`${DIR}/${id}.yaml`, (d) => {
  d.parse_state = 'elements_done';
  d.independent_claims = [{ claim_no: 1, elements: [{ id: 'E-1', source_clause_quote: quote, feature: '两片页板和销轴', structure_terms: ['two_leaves'] }] }];
});
const pendingNow = async () => (await db.select().from(c.pendingFetches)).map((p) => p.publication);
const makeDue = () => db.update(c.pendingFetches).set({ nextTryAt: sql`now()` });

it('新的授权文本暂时取不到时，保留原来的授权文本和要件，取到后才替换', async () => {
  await fetchFamily('US10000001B2', options(), place);
  split('EP20000001.1', 'A hinge comprising two leaves and a pin.');
  site.apps.find((a) => a.application === 'EP20000001.1A')!.publications.push('EP3000001B2');
  site.broken.set('EP3000001B2', down);
  await db.delete(c.rawFiles);
  const { notes } = await fetchFamily('US10000001B2', options());
  expect(notes.join()).toContain('暂时保留 EP3000001B1和拆好的要件');
  expect(record('EP20000001.1')).toMatchObject({ effective_publication: 'EP3000001B1', parse_state: 'elements_done', independent_claims: [{ claim_no: 1 }] });
  expect(existsSync(copy.path(`${DIR}/EP20000001.1.text.json`))).toBe(true);
  // 没到时间的重试不会把它清掉
  expect(await retryMissing(options())).toEqual([]);
  expect(await pendingNow()).toEqual(['EP3000001B2']);
  site.broken.clear();
  await makeDue();
  await retryMissing(options());
  expect(record('EP20000001.1')).toMatchObject({ effective_publication: 'EP3000001B2', parse_state: 'not_split', independent_claims: [] });
  expect(await pendingNow()).toEqual([]);
});

it('拆的是公开文本时也先保留，但不再显示审查中', async () => {
  const cn = site.apps[1]!;
  cn.publications = ['CN111000001A'];
  site.apps[2]!.parent![1] = 'CN111000001A';
  await fetchFamily('US10000001B2', options(), place);
  split('CN202010000001.5', '一种铰链，包括两片页板和销轴。');
  cn.publications = ['CN111000001A', 'CN111000001B'];
  site.broken.set('CN111000001B', down);
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001A', independent_claims: [{ claim_no: 1 }], rights: [{ public_source_status: 'UNKNOWN', status_light: 'YELLOW', note: expect.stringContaining('CN111000001B') }] });
  expect(await pendingNow()).toEqual(['CN111000001B']);
});

it('没取到的授权文本，之后页面漏列了也不降为公开文本', async () => {
  site.broken.set('CN111000001B', down);
  await fetchFamily('US10000001B2', options(), place);
  site.apps[1]!.publications = ['CN111000001A'];
  site.apps[2]!.parent = ['CN202010000001.5A', 'CN111000001A', 'Division'];
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001B', parse_state: 'not_fetched' });
});

it('母案后来公开并成为成员时更新关系，没有查到的成员也一并更新', async () => {
  const parent = site.apps[1]!;
  site.apps.splice(1, 1);
  const child = site.apps.find((a) => a.application === 'CN202110000002.6A')!;
  child.parent = ['CN202010000001.5A', null, 'Division'];
  site.apps[0]!.children = ['CN222000002B'];
  await fetchFamily('US10000001B2', options(), place);
  expect(record('CN202110000002.6').relations).toEqual([{ parent: 'CN202010000001.5', type: 'division', outside_family: 'unpublished' }]);
  site.apps.push(parent);
  site.apps[0]!.children = [];
  parent.children = [];
  await db.delete(c.rawFiles);
  const { crawl } = await fetchFamily('US10000001B2', options());
  expect(crawl.members.some((m) => m.docId === 'CN202110000002.6')).toBe(false);
  expect(record('CN202110000002.6').relations).toEqual([{ parent: 'CN202010000001.5', type: 'division' }]);
});

it('再次指明部位时与原有部位合并', async () => {
  await fetchFamily('US10000001B2', options(), place);
  copy.edit(`${DOMAIN}/domain_schema.yaml`, (d) => { d.component_slots.push({ ...d.component_slots[0], id: 'other_slot', name: '另一部位' }); });
  await fetchFamily('US10000001B2', options(), { domain: 'demo-hinge', slots: ['other_slot'] });
  expect(record('US16000001').domain_slots).toEqual({ 'demo-hinge': ['pin_joint', 'other_slot'] });
});

it('取到的一件通不过检查时只有它标为解析失败，其余照常写入', async () => {
  const page = site.page.bind(site);
  site.page = (p, l) => page(p, l)?.replace(/二枚の羽根と軸とを備える蝶番。|前記軸は中空である、請求項１に記載の蝶番。/g, '（削除）');
  const { crawl } = await fetchFamily('US10000001B2', options(), place);
  expect(crawl.members.filter((m) => m.outcome !== 'complete').map((m) => [m.docId, m.outcome])).toEqual([['JP2019000001', 'failed']]);
  expect([record('JP2019000001').parse_state, record('US16000001').parse_state]).toEqual(['failed', 'not_split']);
  const [pending] = await db.select().from(c.pendingFetches);
  expect([pending!.publication, pending!.reason]).toEqual(['JP7000001B2', expect.stringContaining('独立权利要求')]);
  expect((await portal('JP2019000001')).rights).toMatchObject([{ light: 'YELLOW', reason: '解析失败' }]);
});

it('库里的编号与页面的申请号不同时沿用库里的，家族照常更新', async () => {
  await fetchFamily('US10000001B2', options(), place);
  site.apps[0]!.application = 'US16/900,001';
  site.apps[1]!.publications.push('CN111000001C');
  await db.delete(c.rawFiles);
  const { notes } = await fetchFamily('US10000001B2', options());
  expect(notes.join()).toContain('US16000001：公开源写的申请号是 US16900001');
  expect(record('US16000001').doc_id).toBe('US16000001');
  expect(existsSync(copy.path(`${DIR}/US16900001.yaml`))).toBe(false);
  expect(record('CN202010000001.5').effective_publication).toBe('CN111000001C');
});

it('不知道是否授权的写状态不明，不写审查中', async () => {
  site.apps.push({ application: 'MY2020000001', publications: ['MY1000001A'], status: 'Active' });
  await fetchFamily('US10000001B2', options(), place);
  expect(record('MY2020000001')).toMatchObject({ grant_state: 'unknown', rights: [{ public_source_status: 'UNKNOWN' }] });
});

it('抓取期间数据库连接断开时中止并说明，不写入，锁随即放开', async () => {
  let killed = 0;
  const sleep = async () => {
    if (killed || !site.asked.length) return;
    const { rows } = await admin.db.execute<{ ok: boolean }>(sql`select pg_terminate_backend(l.pid) as ok from pg_locks l join pg_database d on d.oid = l.database where l.locktype = 'advisory' and d.datname = ${name}`);
    killed = rows.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  await expect(fetchFamily('US10000001B2', { ...options(), tools: { fetch: site.fetch, sleep } }, place)).rejects.toThrow('数据库连接断开，操作已中止');
  expect([killed, existsSync(copy.path(DIR))]).toEqual([1, false]);
  expect((await fetchFamily('US10000001B2', options(), place)).state).toBe('done');
});

it.each([['带等待时间的 503 暂停整个数据源', { 'retry-after': '600' }, true], ['不带的按普通错误重试', {}, false]])('%s', async (_, headers, paused) => {
  site.broken.set('JP7000001B2', () => new Response('', { status: 503, headers: headers as Record<string, string> }));
  await fetchFamily('US10000001B2', options(), place);
  const [source] = await db.select().from(c.dataSources);
  expect(Boolean(source!.pausedUntil)).toBe(paused);
  expect(site.asked.filter((a) => a.startsWith('JP7000001B2')).length).toBe(paused ? 1 : 6);
});

it.each([['别国的', 0, 'EP3000001A1', 'EP20000001.1'], ['同一国另一件的', 2, 'CN111000001A', 'CN202010000001.5']])('页面误列%s公开号时，那一件和它拆好的要件都不动', async (_, i, wrong, id) => {
  await fetchFamily('US10000001B2', options(), place);
  split(id, id.startsWith('EP') ? 'A hinge comprising two leaves and a pin.' : '一种铰链，包括两片页板和销轴。');
  const files = () => ['yaml', 'text.json'].map((x) => readFileSync(copy.path(`${DIR}/${id}.${x}`), 'utf8'));
  const before = files();
  site.apps[i]!.publications.unshift(wrong);
  await db.delete(c.rawFiles);
  const { notes } = await fetchFamily('US10000001B2', options());
  expect(files()).toEqual(before);
  expect(notes.join()).toContain(wrong);
});

const cite = (source: string, on = true) => copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => {
  d.knowledge[0].sources = [...d.knowledge[0].sources.filter((s: string) => s !== source), ...(on ? [source] : [])];
});

it('公开文本被设计知识引用、授权文本又没取到时，保留原文，其余照常更新', async () => {
  const cn = site.apps[1]!;
  cn.publications = ['CN111000001A'];
  site.apps[2]!.parent![1] = 'CN111000001A';
  await fetchFamily('US10000001B2', options(), place);
  cite('CN202010000001.5#2');
  cn.publications.push('CN111000001B');
  site.apps[3]!.publications.push('JP2020000001A5');
  site.broken.set('CN111000001B', down);
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(record('CN202010000001.5')).toMatchObject({ effective_publication: 'CN111000001A', rights: [{ public_source_status: 'UNKNOWN', status_light: 'YELLOW' }] });
  expect(record('JP2019000001').publications).toContain('JP2020000001A5');
  expect(await pendingNow()).toEqual(['CN111000001B']);
});

it('新文本里没有设计知识引用的那一条时先不换，改好引用后自动更换', async () => {
  await fetchFamily('US10000001B2', options(), place);
  cite('EP20000001.1#2');
  site.apps.find((a) => a.application === 'EP20000001.1A')!.publications.push('EP3000001B2');
  site.apps[3]!.publications.push('JP2020000001A5');
  const page = site.page.bind(site);
  site.page = (p, l) => (p === 'EP3000001B2' ? page(p, l)!.replace(/<div class="claim" num="2">.*?<\/div><\/div>/s, '').replace('count">2', 'count">1') : page(p, l));
  await db.delete(c.rawFiles);
  const { notes } = await fetchFamily('US10000001B2', options());
  expect(notes.join()).toContain('设计知识 DK-DEMO-001 引用了 EP20000001.1#2，EP3000001B2 里没有');
  expect(record('EP20000001.1').effective_publication).toBe('EP3000001B1');
  expect(record('JP2019000001').publications).toContain('JP2020000001A5');
  const [pending] = await db.select().from(c.pendingFetches);
  expect([pending!.publication, pending!.reason]).toEqual(['EP3000001B2', expect.stringContaining('请先改引用')]);
  cite('EP20000001.1#2', false);
  await makeDue();
  await retryMissing(options());
  expect(record('EP20000001.1')).toMatchObject({ effective_publication: 'EP3000001B2', total_claims_count: 1 });
  expect(await pendingNow()).toEqual([]);
});

const HU = { application: 'HU0800001A', publications: ['HU0800001D0'] };
const checkedOn = () => parse(readFileSync(copy.path(`${DIR}/family.yaml`), 'utf8')).members_checked_on;

it('正式申请没有公开文本的照样列出，不算没取全，也不重试；公开后再次抓取时换用', async () => {
  const hu = { ...HU, publications: [...HU.publications] };
  site.apps.push(hu);
  const { notes } = await fetchFamily('US10000001B2', options(), place);
  expect(notes.join()).not.toContain('有成员没有取到原文');
  expect(record('HU0800001')).toMatchObject({ parse_state: 'not_fetched', effective_publication: 'HU0800001D0', rights: [{ status_light: 'YELLOW', note: expect.stringContaining('只登记了申请，没有公开文本') }] });
  expect((await portal('HU0800001')).rights).toMatchObject([{ light: 'YELLOW', reason: '未取到原文' }]);
  expect(await pendingNow()).toEqual([]);
  const asked = site.asked.length;
  expect(await retryMissing(options(), true)).toEqual([]);
  expect(site.asked).toHaveLength(asked);

  // 其他成员都取全时，家族的核对日期照常更新
  copy.edit(`${DIR}/family.yaml`, (d) => { d.members_checked_on = '2020-01-01'; });
  await fetchFamily('US10000001B2', options());
  expect(checkedOn()).not.toBe('2020-01-01');

  hu.publications.push('HUP0800001A1');
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(record('HU0800001')).toMatchObject({ parse_state: 'not_split', effective_publication: 'HUP0800001A1' });
});

it('只登记了申请的，页面没取到或公开文本没取到时仍要重试', async () => {
  const hu = { ...HU, publications: [...HU.publications] };
  site.apps.push(hu);
  site.broken.set('HU0800001D0', down);
  await fetchFamily('US10000001B2', options(), place);
  expect(record('HU0800001D0').parse_state).toBe('not_fetched');
  expect(await pendingNow()).toEqual(['HU0800001D0']);
  copy.edit(`${DIR}/family.yaml`, (d) => { d.members_checked_on = '2020-01-01'; });
  await fetchFamily('US10000001B2', options());
  expect(checkedOn()).toBe('2020-01-01');

  // 页面取到后换成正式编号，不再重试
  site.broken.clear();
  await retryMissing(options(), true);
  expect(existsSync(copy.path(`${DIR}/HU0800001D0.yaml`))).toBe(false);
  expect(record('HU0800001').effective_publication).toBe('HU0800001D0');
  expect(await pendingNow()).toEqual([]);

  hu.publications.push('HUP0800001A1');
  site.broken.set('HUP0800001A1', down);
  await db.delete(c.rawFiles);
  await fetchFamily('US10000001B2', options());
  expect(await pendingNow()).toEqual(['HUP0800001A1']);
});

it('其他页面已写明申请号、自己的页面却没取到的，不能当作没有公开文本，仍要重试', async () => {
  site.apps.push({ ...HU, worldwide: true });
  site.broken.set('HU0800001D0', down);
  const { notes } = await fetchFamily('US10000001B2', options(), place);
  // 编号已经是申请号，但页面没有读到
  expect(record('HU0800001')).toMatchObject({ parse_state: 'not_fetched', rights: [{ note: expect.stringMatching(/^没有取到/) }] });
  expect(record('HU0800001').raw_file).toBeUndefined();
  expect(notes.join()).toContain('有成员没有取到原文');
  expect(await pendingNow()).toEqual(['HU0800001D0']);
  copy.edit(`${DIR}/family.yaml`, (d) => { d.members_checked_on = '2020-01-01'; });
  await fetchFamily('US10000001B2', options());
  expect(checkedOn()).toBe('2020-01-01');

  site.broken.clear();
  await makeDue();
  expect((await retryMissing(options())).flatMap((r) => r.members.map((m) => m.docId))).toEqual(['HU0800001']);
  expect(record('HU0800001')).toMatchObject({ raw_file: expect.stringContaining('HU0800001D0'), rights: [{ note: expect.stringMatching(/^只登记了申请，没有公开文本/) }] });
  expect(readLibrary(copy.root).issues).toEqual([]);
  expect(await pendingNow()).toEqual([]);
  expect(await retryMissing(options(), true)).toEqual([]);
  await fetchFamily('US10000001B2', options());
  expect(checkedOn()).not.toBe('2020-01-01');
});
