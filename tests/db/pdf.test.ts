import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { type Api, buildApp, collectionSchema as c, connect, type Db, domainInUse, enqueueJobs, familiesInProgress, hasPgroonga, migrateAll } from '@mech-design/server';
import { enqueueRetries, enqueuePdfs, fetchNow, type JobOptions, pdfLinkOf, readPageFacts, runNext } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN } from '../library.ts';
import { signedIn } from '../login.ts';
import { sampleApps, Site } from '../patent-site.ts';
import { buildTestPdf } from '../pdf.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let site: Site;
let waits: number[];

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !(await hasPgroonga(admin.db)), collection: true });
});
afterAll(async () => {
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});
beforeEach(async () => {
  await db.execute(sql`truncate knowledge_extractions, review_items, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, patent_pdfs, pending_fetches, unplaced_families, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 1, state: 'enabled' });
  copy = new Copy(db);
  site = new Site(sampleApps());
  waits = [];
  await copy.save();
});
afterEach(() => copy.disposeFresh());

const bytes = buildTestPdf(['A hinge']);
const pdf = () => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/pdf' } });
const options = (): JobOptions => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async (ms) => void waits.push(ms) }, split: { secret: undefined } });
/** 没有设置模型，任务停在拆解，正好看出 PDF 没有拦住它 */
const fetchUs = async () => {
  const result = await fetchNow(options(), 'US10000001B2', { domain: 'demo-hinge', slots: ['pin_joint'] });
  expect(result).toMatchObject({ state: 'failed', problem: expect.stringContaining('还没有设置大模型') });
};
const notes = async () => (await db.select({ m: c.jobLogs.message }).from(c.jobLogs).where(eq(c.jobLogs.step, 'pdf')).orderBy(c.jobLogs.id)).map((l) => l.m);
const row = async (publication: string) => (await db.select().from(c.patentPdfs).where(eq(c.patentPdfs.publication, publication)))[0];
const source = async () => (await db.select().from(c.dataSources))[0]!;
const ask = async (path: string, collection = true) => {
  const app = signedIn(buildApp({ db, root: copy.root, collection }), db);
  try {
    return await app.inject({ url: `/api/${path}` });
  } finally {
    await app.close();
  }
};
const page = async (id: string) => (await ask(`patents/${id}`)).json<Api['patent']>();
/** 补抓一轮：排队并做完 */
const fill = async () => {
  await enqueuePdfs(db, copy.root);
  const results = [];
  for (let r = await runNext(options()); r; r = await runNext(options())) results.push([r.job.kind, r.state]);
  return results;
};
const later = () => db.update(c.patentPdfs).set({ nextTryAt: sql`now() - interval '1 minute'` });

it('抓取时按限速另存 PDF，原文页显示 PDF；没有的显示保存的网页并说明', async () => {
  site.pdfs.set('US10000001B2', pdf);
  await fetchUs();
  expect(site.askedPdfs).toEqual(['US10000001B2']);
  // 每次请求都排队，与专利页共用同一个间隔
  expect(waits.length).toBeGreaterThanOrEqual(site.asked.length + site.askedPdfs.length - 1);
  expect(await notes()).toEqual(['已另存 1 件', expect.stringMatching(/^数据源没有 PDF，用保存的网页代替：.*JP7000001B2/)]);

  const saved = (await row('US10000001B2'))!;
  expect(saved.path).toMatch(new RegExp(`^${DOMAIN}/raw/patents/US10000001B2\\.[0-9a-f]{8}\\.pdf$`));
  expect(readFileSync(copy.path(saved.path!)).equals(bytes)).toBe(true);
  expect(await page('US16000001')).toMatchObject({ original: 'pdf', pdf: null });
  const file = await ask('patents/US16000001/original');
  expect([file.headers['content-type'], file.rawPayload.equals(bytes)]).toEqual(['application/pdf', true]);
  expect(await page('JP2019000001')).toMatchObject({ original: 'html', pdf: 'absent' });
  // 不采集的环境没有这张表，照常看网页
  expect((await ask('patents/US16000001', false)).json()).toMatchObject({ original: 'html', pdf: null });

  const [job] = await db.select().from(c.ingestJobs);
  const { patents } = (await ask(`jobs/${job!.id}`)).json<Api['job']>();
  expect(patents.filter((p) => ['US', 'JP'].includes(p.country)).map((p) => [p.country, p.pdf])).toEqual([['JP', 'absent'], ['US', 'saved']]);
  // 已存的和没有的都不再请求，也不再排队
  expect(await fill()).toEqual([]);
  // PDF 不在了的，退回网页，并重新去取
  rmSync(copy.path(saved.path!));
  expect(await page('US16000001')).toMatchObject({ original: 'html', pdf: 'waiting' });
  expect(await fill()).toEqual([['pdf', 'done']]);
  expect(await page('US16000001')).toMatchObject({ original: 'pdf' });
});

it.each([
  ['文件不存在时对方回 403', () => new Response('', { status: 403 }), '数据源上没有这个文件', 1],
  ['404', () => new Response('', { status: 404 }), '数据源上没有这个文件', 1],
  ['返回的是网页', () => new Response('<html>sign in</html>'), '返回的不是 PDF', 2],
  ['跳到别处', () => new Response('', { status: 302, headers: { location: 'http://10.0.0.1/' } }), '对方换了地址', 1],
  ['太大', () => new Response('%PDF-', { headers: { 'content-length': String(200 * 1024 * 1024) } }), '文件超过 100 MB', 1],
  ['对方出错', () => new Response('', { status: 500 }), '对方返回错误 500', 2],
])('%s：写明原因，不暂停数据源，也不耽误其余', async (_, reply, reason, tries) => {
  site.pdfs.set('US10000001B2', reply).set('JP7000001B2', pdf);
  await fetchUs();
  expect(await notes()).toContain(`US10000001B2：没有取到 PDF。${reason}`);
  expect(site.askedPdfs.filter((p) => p === 'US10000001B2')).toHaveLength(tries);
  expect((await source()).pausedUntil).toBeNull();
  expect(await page('US16000001')).toMatchObject({ original: 'html', pdf: 'failed' });
  expect(await page('JP2019000001')).toMatchObject({ original: 'pdf' });
  expect(readdirSync(copy.path(`${DOMAIN}/raw/patents`)).filter((f) => /^US10000001B2.*(pdf|part)$/.test(f))).toEqual([]);
});

it.each(['http://patents.example.test/files/US10000001B2.pdf', 'https://10.0.0.1/files/US10000001B2.pdf', 'https://a@patents.example.test/files/US10000001B2.pdf', 'javascript:1', '/files/US10000001B2.pdf'])('地址 %s 不去请求', async (address) => {
  site.pdfs.set('US10000001B2', pdf);
  site.pdfUrl = () => address;
  await fetchUs();
  expect(site.askedPdfs).toEqual([]);
  expect((await row('US10000001B2'))!.problem).toBe('PDF 的地址不在专利站，没有去取');
});

it('对方要求放慢时暂停数据源并停下，恢复后由后台补齐', async () => {
  site.pdfs.set('US10000001B2', () => new Response('', { status: 429, headers: { 'retry-after': '120' } })).set('JP7000001B2', () => new Response('', { status: 429 }));
  await fetchUs();
  expect(site.askedPdfs).toHaveLength(1);
  expect((await source()).pausedUntil!.getTime()).toBeGreaterThan(Date.now() + 60_000);
  expect((await notes()).at(-1)).toMatch(/^还有 \d+ 件没有取 PDF，以后自动补上/);
  // 暂停期间不排队
  expect(await fill()).toEqual([]);
  await db.update(c.dataSources).set({ pausedUntil: null });
  await later();
  site.pdfs.set('US10000001B2', pdf).set('JP7000001B2', pdf);
  expect(await fill()).toEqual([['pdf', 'done']]);
  expect([(await row('US10000001B2'))!.path, (await row('JP7000001B2'))!.path]).not.toContain(null);
});

it('连不上 PDF 所在的网站时不逐件等，任务照常拆解', async () => {
  const offline = () => { throw new TypeError('fetch failed'); };
  for (const a of site.apps) for (const p of a.publications) site.pdfs.set(p, offline);
  await fetchUs();
  expect(new Set(site.askedPdfs).size).toBe(1);
  expect((await notes()).at(-1)).toMatch(/^还有 \d+ 件没有取 PDF，以后自动补上。网络连接失败/);
  // 网站不通时别的也不去取，不会每分钟新建任务；多久都不算到次数里，通了就补上
  expect(await fill()).toEqual([]);
  for (let i = 0; i < 7; i++) {
    await later();
    expect(await fill()).toEqual([['pdf', 'done']]);
  }
  for (const p of site.pdfs.keys()) site.pdfs.set(p, pdf);
  await later();
  expect(await fill()).toEqual([['pdf', 'done']]);
  expect(await page('US16000001')).toMatchObject({ original: 'pdf' });
});

it('已入库的专利由后台补抓，不再请求专利页；没取到的到时间才再试，次数有限', async () => {
  site.pdfs.set('US10000001B2', pdf).set('JP7000001B2', () => new Response('', { status: 500 }));
  await fetchUs();
  // 以前的版本抓取的，没有 PDF 的登记，也没有原件登记
  await db.delete(c.patentPdfs);
  await db.delete(c.rawFiles);
  const asked = site.asked.length;
  expect(await page('US16000001')).toMatchObject({ original: 'html', pdf: 'waiting' });
  await enqueueRetries(db, copy.root);
  expect(await fill()).toEqual([['pdf', 'done']]);
  expect(site.asked).toHaveLength(asked);
  expect(await page('US16000001')).toMatchObject({ original: 'pdf' });
  expect(await fill()).toEqual([]);
  for (let i = 2; i <= 6; i++) {
    await later();
    expect(await fill()).toEqual([['pdf', 'done']]);
    expect((await row('JP7000001B2'))!.failures).toBe(i);
  }
  await later();
  expect(await fill()).toEqual([]);
  // 不算失败的任务，不进待办
  expect((await ask('todo')).json<Api['todo']>().jobs.map((j) => j.kind)).toEqual(['fetch']);
});

it('按现用的公开文本找 PDF：换成授权文本后不显示公开文本的', async () => {
  const jp = site.apps.find((a) => a.application === 'JP2019000001A')!;
  site.pdfs.set('JP7000001B2', pdf);
  await fetchUs();
  expect(await page('JP2019000001')).toMatchObject({ original: 'pdf' });
  expect(jp.publications).toContain('JP2020000001A');
  await db.update(c.patentPdfs).set({ publication: 'JP2020000001A' }).where(eq(c.patentPdfs.publication, 'JP7000001B2'));
  expect(await page('JP2019000001')).toMatchObject({ original: 'html', pdf: 'waiting' });
});

it('以前没有 PDF 的，再抓取时网页上有了就补上；链接不算网页内容变了，不另存一份网页', async () => {
  await fetchUs();
  expect((await row('US10000001B2'))!.url).toBeNull();
  const before = readdirSync(copy.path(`${DOMAIN}/raw/patents`));
  const plain = site.page('US10000001B2', 'en')!;
  site.pdfs.set('US10000001B2', pdf);
  const linked = site.page('US10000001B2', 'en')!;
  expect([pdfLinkOf(plain), pdfLinkOf(linked)]).toEqual([undefined, 'https://patents.example.test/files/US10000001B2.pdf']);
  expect(readPageFacts(linked)).toEqual(readPageFacts(plain));
  await db.update(c.rawFiles).set({ checkedAt: sql`now() - interval '9 days'` });
  await fetchUs();
  expect(await page('US16000001')).toMatchObject({ original: 'pdf' });
  expect(readdirSync(copy.path(`${DOMAIN}/raw/patents`)).filter((f) => f.endsWith('.html'))).toEqual(before.filter((f) => f.endsWith('.html')));
  expect(existsSync(copy.path((await row('US10000001B2'))!.path!))).toBe(true);
});

it('收到一半就停住的只等一次，也不接着取别的；这一件计入次数', async () => {
  const stalled = () => new Response(new ReadableStream({ start: (ctl) => { ctl.error(Object.assign(new Error('timeout'), { name: 'TimeoutError' })); } }));
  for (const a of site.apps) for (const p of a.publications) site.pdfs.set(p, stalled);
  await fetchUs();
  expect(site.askedPdfs).toHaveLength(1);
  expect(await row(site.askedPdfs[0]!)).toMatchObject({ failures: 1, unreachable: false, problem: '等待超过 2 分钟没有取完' });
});

it('PDF 换了地址，再抓取时改用新的', async () => {
  site.pdfs.set('US10000001B2', () => new Response('', { status: 403 }));
  await fetchUs();
  site.pdfUrl = (p) => `https://patents.example.test/moved/files/${p}.pdf`;
  site.pdfs.set('US10000001B2', pdf);
  await db.update(c.rawFiles).set({ checkedAt: sql`now() - interval '9 days'` });
  await fetchUs();
  expect((await row('US10000001B2'))).toMatchObject({ url: 'https://patents.example.test/moved/files/US10000001B2.pdf', problem: null });
  expect(await page('US16000001')).toMatchObject({ original: 'pdf' });
});

it('在存 PDF 时一再中断的，跳过这一步接着拆解；每存下一件重新计中断次数', async () => {
  site.pdfs.set('US10000001B2', pdf);
  await fetchUs();
  const [{ id } = { id: 0 }] = await db.select().from(c.ingestJobs);
  const at = async (interruptions: number) => {
    await db.delete(c.patentPdfs);
    site.askedPdfs.length = 0;
    await db.update(c.ingestJobs).set({ state: 'queued', step: 'pdf', interruptions }).where(eq(c.ingestJobs.id, id));
    expect((await runNext(options()))!.problem).toContain('还没有设置大模型');
    return (await db.select().from(c.ingestJobs).where(eq(c.ingestJobs.id, id)))[0]!;
  };
  expect((await at(1)).interruptions).toBe(0);
  expect(site.askedPdfs).toHaveLength(1);
  expect((await at(2)).step).toBe('split');
  expect(site.askedPdfs).toEqual([]);
  expect((await notes()).at(-1)).toContain('接连中断');
});

it('排着补抓 PDF 时，没拆解的照列在待处理，设计知识照常提炼，也不妨碍删除品类', async () => {
  await fetchUs();
  await db.update(c.ingestJobs).set({ state: 'closed' });
  const split = async () => (await ask('review')).json<Api['review']>().split.length;
  const before = await split();
  expect(before).toBeGreaterThan(0);
  await enqueueJobs(db, 'pdf', ['FAM-US16000001']);
  expect(await split()).toBe(before);
  expect(await familiesInProgress(db)).toEqual([]);
  expect(await db.transaction((tx) => domainInUse(tx, 'no-such', null))).toBeUndefined();
  await db.update(c.ingestJobs).set({ state: 'running' }).where(eq(c.ingestJobs.kind, 'pdf'));
  expect(await familiesInProgress(db)).toEqual([]);
  expect(await db.transaction((tx) => domainInUse(tx, 'no-such', null))).toContain('还有任务没有做完');
});

it('要补的家族再多，一次也只排 5 个', async () => {
  await enqueueJobs(db, 'pdf', ['A', 'B', 'C', 'D', 'E']);
  await fetchUs();
  await db.delete(c.patentPdfs);
  await enqueuePdfs(db, copy.root);
  expect(await db.$count(c.ingestJobs, eq(c.ingestJobs.kind, 'pdf'))).toBe(5);
});
