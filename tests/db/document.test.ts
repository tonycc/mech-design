import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { BusyError, collectionSchema as c, connect, createReport, type Db, documentTermIds, getJob, hasPgroonga, listChanges, listReview, listTerms, migrateAll, processUpload, reservedRecordIds, retryJob, schema, withFetchLock } from '@mech-design/server';
import { correctKnowledge, dropUnusedTerms, importLibrary, type JobOptions, publishChanges, readLibrary, resolveTerm, reviewer, runNext, uploadFile } from '@mech-design/wiki-compiler';
import { DocumentModel, failWith, reply, type Said } from '../document-model.ts';
import { Copy, REPO } from '../library.ts';
import { sampleApps, Site } from '../patent-site.ts';
import { buildTestPdf, scanned } from '../pdf.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let model: DocumentModel;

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
  await db.execute(sql`truncate error_reports, document_pages, document_conclusions, review_items, uploaded_files, record_changes, releases, ingest_jobs, job_logs, model_settings, model_steps restart identity cascade`);
  copy = new Copy();
  model = new DocumentModel();
  await importLibrary(db, readLibrary(copy.root));
});
afterEach(() => copy.disposeFresh());

type Step = 'scan' | 'conclusions' | 'knowledge_review' | 'terms';
const SPLITTING: Step[] = ['conclusions', 'knowledge_review', 'terms'];
async function useModels(steps: Step[] = ['scan', ...SPLITTING]) {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).onConflictDoUpdate({ target: c.modelSettings.name, set: { model: 'model-a' } }).returning();
  await db.insert(c.modelSteps).values(steps.map((step) => ({ step, modelId: row!.id }))).onConflictDoNothing();
}
const options = (more: Partial<JobOptions> = {}): JobOptions => ({ db, root: copy.root, tools: { fetch: new Site(sampleApps()).fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } }, ...more });
const upload = (bytes: Buffer, fileName = 'guide.pdf', title = '示例铰链手册', runsJobs = true, domain = 'demo-hinge') =>
  uploadFile({ db, root: copy.root, runsJobs }, { domain, kind: 'handbook', fileName, contentBase64: bytes.toString('base64'), title, authorOrPublisher: '示例出版社', edition: '2025' } as Parameters<typeof uploadFile>[1]);
const job = async (id: number) => (await getJob(db, id))!;
const result = async (id: number) => (await job(id)).document!;
const file = (refId: string) => copy.path(`domains/demo-hinge/records/knowledge/${refId}.yaml`);
const published = (refId: string): any[] => (existsSync(file(refId)) ? parse(readFileSync(file(refId), 'utf8')).knowledge ?? [] : []);
const inDb = async (refId: string) => (await db.execute<{ n: number }>(sql`select count(*)::int as n from design_knowledge where sources @> ${JSON.stringify([`${refId}#第 1 页`])}::jsonb`)).rows[0]!.n;
const held = () => db.select().from(c.reviewItems);
/** 凑够字数的普通一页 */
const page = (...lines: string[]) => [...lines, ...Array.from({ length: 5 }, (_, i) => `Plain remark ${'abcde'[i]} about the demo hinge, without anything to extract.`)].join('\n');

it('普通 PDF：不设识别模型也能处理，结论带引文和页码发布，原文不进记录', async () => {
  await useModels(SPLITTING);
  const { jobId, upload: { refId, id } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm'), page('Load limit is 35 N')]));
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  const records = published(refId!);
  expect(records).toMatchObject([
    { statement: 'Wear 的限值为 0.2 mm', value: 0.2, unit: 'mm', sources: [`${refId}#第 1 页`], reviewed_by: null },
    { statement: 'Load 的限值为 35 N', value: 35, unit: 'N', sources: [`${refId}#第 2 页`] },
  ]);
  // 仓库是公开的
  expect(readFileSync(file(refId!), 'utf8')).not.toMatch(/limit is|Plain remark/);
  const r = await result(jobId!);
  expect(r.conclusions.map((x) => [x.recordId, x.quotes[0]!.text])).toEqual([[records[0].record_id, 'Wear limit is 0.2 mm'], [records[1].record_id, 'Load limit is 35 N']]);
  expect(model.count('scan')).toBe(0);
  expect(await held()).toEqual([]);
  // 已处理的不能再开始
  await expect(processUpload(db, id)).rejects.toThrow('已经处理过');
  // 候选用语写进用语表，来源能查到
  const terms = await listTerms(db);
  expect(JSON.stringify(terms)).toContain(`${refId} 第 1 页`);
});

it('扫描 PDF 与混合 PDF：只识别扫描页，看不清的页列出来、不产出结论', async () => {
  await useModels();
  model.scans = [{ text: 'Wear limit is 0.2 mm' }, { text: 'Gap limit is 0.9 mm', clear: false, problem: '右下角被遮住' }, { text: '' }];
  const picture = await scanned(page('Wear limit is 0.2 mm'));
  const { jobId, upload: { refId } } = await upload(buildTestPdf([picture, page('Load limit is 35 N'), picture, '', picture]));
  expect(await runNext(options())).toMatchObject({ state: 'done', problem: '第 3、5 页识别不清，没有从中提炼' });
  expect(model.count('scan')).toBe(3);
  expect(model.asked[0]!.image!.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(published(refId!).map((r) => [r.sources[0].split('#')[1], r.credibility.includes('扫描件')])).toEqual([['第 1 页', true], ['第 2 页', false]]);
  expect((await result(jobId!)).unclear).toEqual([{ no: 3, problem: '右下角被遮住' }, { no: 5, problem: '没有识别出文字' }]);
  expect(JSON.stringify(model.asked.filter((a) => a.step === 'conclusions'))).not.toContain('Gap limit');
}, 60_000);

it('有扫描页而没设识别模型：停下说明，设好后重试成功', async () => {
  await useModels(SPLITTING);
  const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Load limit is 35 N'), await scanned(page('x'))]));
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('识别扫描件') });
  expect(model.asked).toEqual([]);
  await useModels(['scan']);
  model.scans = [{ text: 'Wear limit is 0.2 mm' }];
  await retryJob(db, jobId!);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!)).toHaveLength(2);
}, 60_000);

it('没设拆结论的模型：停下说明', async () => {
  await upload(buildTestPdf([page('Load limit is 35 N')]));
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('拆成单条结论') });
});

it('去掉单位、去掉来源、页码写错、数值不在引文里：重拆 3 次仍不对的进入待处理，其余照常发布', async () => {
  await useModels();
  model.spoil = (said) => {
    const text = said.quotes?.[0]?.text ?? String(said.statement);
    if (text.startsWith('NoSource')) return { ...said, quotes: [] };
    if (text.startsWith('WrongPage')) return { ...said, quotes: [{ page: 2, text }] };
    if (text.startsWith('WrongValue')) return { ...said, value: 9, statement: 'WrongValue 的限值为 9 mm' };
    return said;
  };
  const { jobId, upload: { refId } } = await upload(buildTestPdf([
    page('NoUnit limit is 5', 'NoSource limit is 6 mm', 'WrongPage limit is 7 mm', 'WrongValue limit is 8 mm', 'Good limit is 0.2 mm', 'Odd limit is 3 ksi'), page('Other limit is 1 mm'),
  ]));
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!).map((r) => r.statement)).toEqual(['Good 的限值为 0.2 mm', 'Other 的限值为 1 mm']);
  // 第一次整批，后两次只问没通过的
  expect(model.count('conclusions')).toBe(3);
  expect(model.asked.filter((a) => a.step === 'conclusions').at(-1)!.prompt.split('没有通过的结论：')[1]).not.toMatch(/Good|NoUnit/);
  const reasons = Object.fromEntries((await result(jobId!)).conclusions.filter((x) => x.reason).map((x) => [String(x.statement).split(' ')[0], x.reason]));
  expect(reasons).toMatchObject({
    NoUnit: expect.stringContaining('有数值没有单位'), NoSource: expect.stringContaining('没有来源'), WrongPage: expect.stringContaining('不在所标的第 2 页，而在第 1 页'),
    WrongValue: expect.stringContaining('不在引文里'), Odd: expect.stringContaining('不在允许的单位表内'),
  });
  expect(await held()).toHaveLength(5);
  expect((await result(jobId!)).conclusions.filter((x) => x.reviewItemId && !x.recordId)).toHaveLength(5);
  // 处理时带上看到的那一版，换过草稿的拒绝
  const act = reviewer({ db, root: copy.root, runsJobs: true });
  const handler = { by: '测试账号', on: '2026-12-20' };
  const [first] = (await listReview(db)).conclusions;
  await db.update(c.reviewItems).set({ reason: '换成了新的草稿' }).where(eq(c.reviewItems.id, first!.id));
  await expect(act.dropConclusion(first!.id, first!.version, handler)).rejects.toThrow('请刷新页面');
  expect(await act.dropConclusion(first!.id, (await listReview(db)).conclusions[0]!.version, handler)).toEqual({});
});

it('同一指标的两种硬度标度都能发布；没有写标度的进入待处理', async () => {
  await useModels();
  model.spoil = (said) => ({ ...said, metric: '表面硬度' });
  const { upload: { refId } } = await upload(buildTestPdf([page('Pin limit is 58 HRC', 'Leaf limit is 900 HV', 'Bush limit is 60')]));
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!).map((r) => [r.metric, r.value, r.unit])).toEqual([['表面硬度（HRC）', 58, 'HRC'], ['表面硬度（HV）', 900, 'HV']]);
  expect((await listReview(db)).conclusions.map((x) => x.reason)).toEqual([expect.stringContaining('有数值没有单位')]);
});

it('范围只在最后写一次单位的照常发布', async () => {
  await useModels();
  model.spoil = (said) => ({ ...said, statement: '间隙为 0.1 至 0.3 mm', metric: null, value: null, unit: null, quotes: [{ page: 1, text: 'Gap from 0.1 to 0.3 mm.' }] });
  const { upload: { refId } } = await upload(buildTestPdf([page('Gap limit is 0.3 mm', 'Gap from 0.1 to 0.3 mm.')]));
  await runNext(options());
  expect(published(refId!).map((r) => r.statement)).toEqual(['间隙为 0.1 至 0.3 mm']);
  expect(await held()).toEqual([]);
});

it('通用资料：还没有通用用语表时新建，再有新的接着加', async () => {
  await useModels();
  // 示例里唯一的通用用语改放到品类里
  const terms = copy.path('common/structure_terms.yaml');
  const schema = copy.path('domains/demo-hinge/domain_schema.yaml');
  const own = parse(readFileSync(schema, 'utf8'));
  writeFileSync(schema, stringify({ ...own, structure_terms: [...own.structure_terms, ...parse(readFileSync(terms, 'utf8')).structure_terms] }));
  rmSync(terms);
  await upload(Buffer.from('Wear limit is 0.2 mm'), 'a.txt', '甲册', true, 'common');
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(parse(readFileSync(terms, 'utf8')).structure_terms).toEqual([{ id: 'cup', kind: '零件', name: '油杯', key: true, candidate: true }]);
  model.special = (step) => (step === 'terms' ? reply({ items: [{ id: 'K1', terms: ['seal'] }], new_terms: [{ id: 'seal', kind: '零件', name: '油封' }] }) : undefined);
  await upload(Buffer.from('Load limit is 35 N'), 'b.txt', '乙册', true, 'common');
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(parse(readFileSync(terms, 'utf8')).structure_terms.map((t: { id: string }) => t.id)).toEqual(['cup', 'seal']);
});

it('重拆改对了的照常发布', async () => {
  await useModels();
  model.spoil = (said, attempt) => (attempt === 1 ? { ...said, quotes: [{ page: 7, text: 'Wear limit is 0.2 mm' }] } : { ...said, quotes: [{ page: 1, text: 'Wear limit is 0.2 mm' }] });
  const { upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]));
  await runNext(options());
  expect(published(refId!)).toHaveLength(1);
  expect(await held()).toEqual([]);
});

it('失效模式：不写严重度就发布；没有部位的进待处理，任务不报错', async () => {
  await useModels();
  const failure = (said: Said, slots: string[]) => ({ ...said, kind: 'failure_mode', slots, required_measure: '更换销轴', measure_quote: said.quotes, severity: '高' });
  const slot = readLibrary(copy.root).vocabularies.get('demo-hinge')!.componentSlots[0]!.id;
  model.spoil = (said) => failure(said, said.quotes![0]!.text.startsWith('Wear') ? [slot] : []);
  const { upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm', 'Load limit is 35 N')]));
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!)).toMatchObject([{ kind: 'failure_mode', severity: null, reviewed_by: null }]);
  expect(await held()).toHaveLength(1);
});

it('模型连续失败：停下可重试，已拆好的批次不重做，结论不重复', async () => {
  await useModels();
  const { jobId, upload: { refId } } = await upload(buildTestPdf(Array.from({ length: 9 }, (_, i) => page(`Item${i + 1} limit is ${i + 1} mm`))));
  model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('page 写 1】') ? failWith(500) : undefined);
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringMatching(/没有拆完/) });
  expect(published(refId!)).toEqual([]);
  expect((await result(jobId!)).split).toBe(4);
  model.special = undefined;
  const before = model.asked.length;
  await retryJob(db, jobId!);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(model.asked.slice(before).filter((a) => a.step === 'conclusions')).toHaveLength(2);
  expect(published(refId!).map((r) => r.value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
}, 60_000);

it('识别中途接口出错：不算识别不清，重试只识别剩下的页', async () => {
  await useModels();
  const picture = await scanned(page('x'));
  const { jobId, upload: { refId } } = await upload(buildTestPdf([picture, picture]));
  model.scans = [{ text: 'Wear limit is 0.2 mm' }, { text: 'Load limit is 35 N' }];
  model.special = (step) => (step === 'scan' && model.count('scan') > 1 ? failWith(500) : undefined);
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('第 2 页没有识别') });
  expect(await result(jobId!)).toMatchObject({ toScan: 1, unclear: [] });
  model.special = undefined;
  const before = model.count('scan');
  await retryJob(db, jobId!);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(model.count('scan') - before).toBe(1);
  expect(published(refId!)).toHaveLength(2);
}, 60_000);

it('跨页的句子只收一次', async () => {
  await useModels();
  const long = (line: string) => page(line) + '\nfiller words here and there'.repeat(160);
  const { upload: { refId } } = await upload(Buffer.from(`<h1>One</h1><p>${long('Wear limit is 0.2 mm').replaceAll('\n', '</p><p>')}</p>`), 'a.html');
  // 每一批都把第一段的那条再说一遍
  model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('page 写 1】')
    ? reply({ language: 'en', conclusions: [{ kind: 'baseline', statement: 'Wear 的限值为 0.2 mm', metric: 'Wear限值', value: 0.2, unit: 'mm', quotes: [{ page: 1, text: 'Wear limit is 0.2 mm' }] }] }) : undefined);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!)).toHaveLength(1);
  expect(published(refId!)[0].sources).toEqual([`${refId}#“One”一节`]);
});

it('写文件时中断：留下的文件认得出来，重跑不重复', async () => {
  await useModels();
  const { jobId, upload: { refId, id } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm', 'NoUnit limit is 5')]));
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  const first = published(refId!);
  const [row] = await db.select().from(c.documentConclusions).where(eq(c.documentConclusions.recordId, first[0].record_id));
  // 还原成“文件写好了，数据库还没有提交就断电”的样子：编号已预定，其余都没有生效
  await db.update(c.documentConclusions).set({ reviewItemId: null, settled: false });
  await db.delete(c.reviewItems);
  await db.update(c.uploadedFiles).set({ processedAt: null }).where(eq(c.uploadedFiles.id, id));
  await db.update(c.ingestJobs).set({ state: 'running', finishedAt: null }).where(eq(c.ingestJobs.id, jobId!));
  expect(await reservedRecordIds(db)).toContain(row!.recordId);
  const asked = model.asked.length;
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!)).toEqual(first);
  expect(await inDb(refId!)).toBe(1);
  expect(await held()).toHaveLength(1);
  expect(model.asked.length).toBe(asked);
});

it('发布时数据库出错：文件还原，重试后只有一份', async () => {
  await useModels();
  const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm', 'NoUnit limit is 5')]));
  await db.execute(sql`create function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
  await db.execute(sql`create trigger refuse before insert on design_knowledge for each row execute function refuse()`);
  try {
    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('记录已还原') });
  } finally {
    await db.execute(sql`drop trigger refuse on design_knowledge`);
    await db.execute(sql`drop function refuse()`);
  }
  expect(existsSync(file(refId!))).toBe(false);
  expect(await held()).toEqual([]);
  await retryJob(db, jobId!);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!)).toHaveLength(1);
  expect(await held()).toHaveLength(1);
});

it('同一文件重复上传不再处理；并发上传两份都处理，编号不冲突', async () => {
  await useModels();
  const [a, b] = await Promise.all([upload(buildTestPdf([page('Wear limit is 0.2 mm')]), 'a.pdf', '甲册'), upload(buildTestPdf([page('Load limit is 35 N')]), 'b.pdf', '乙册')]);
  expect(a.upload.refId).not.toBe(b.upload.refId);
  await expect(upload(buildTestPdf([page('Wear limit is 0.2 mm')]), 'again.pdf', '甲册')).rejects.toThrow('已有同一文件');
  expect(await db.select().from(c.ingestJobs)).toHaveLength(2);
  await Promise.allSettled([runNext(options({ waitMs: 10_000 })), runNext(options({ waitMs: 10_000 }))]);
  while (await runNext(options())) { /* 还在排队的 */ }
  const ids = [...published(a.upload.refId!), ...published(b.upload.refId!)].map((r) => r.record_id);
  expect(new Set(ids).size).toBe(2);
});

it('模型调用期间别的操作能拿到抓取锁写入，文档任务不被当作中断', async () => {
  await useModels();
  const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]));
  let other = 0;
  model.special = async (step) => {
    if (step !== 'conclusions') return undefined;
    // 拿到锁会把没有人占着的任务放回队列；其间另一份文件写进记录
    await withFetchLock(db, async () => { other++; });
    await upload(Buffer.from('Just a remark.'), 'note.txt', '另一册', false);
    expect(await db.select({ state: c.ingestJobs.state, interruptions: c.ingestJobs.interruptions }).from(c.ingestJobs)).toEqual([{ state: 'running', interruptions: 0 }]);
    expect(await runNext(options())).toBeUndefined();
    return undefined;
  };
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(other).toBe(1);
  expect(await job(jobId!)).toMatchObject({ state: 'done' });
  expect(published(refId!)).toHaveLength(1);
  expect(readLibrary(copy.root).references.some((r) => r.record.title === '另一册')).toBe(true);
});

it('写入时一直等不到锁：放回队列，下次直接发布', async () => {
  await useModels();
  const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]));
  let free!: () => void;
  let holding: Promise<void> | undefined;
  model.special = async (step) => {
    if (step === 'terms') await new Promise<void>((taken) => { holding = withFetchLock(db, () => { taken(); return new Promise<void>((r) => { free = r; }); }); });
    return undefined;
  };
  await expect(runNext(options({ waitMs: 1000 }))).rejects.toThrow(BusyError);
  free();
  await holding;
  expect((await job(jobId!)).state).toBe('queued');
  model.special = undefined;
  const asked = model.asked.length;
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(model.asked.length).toBe(asked);
  expect(published(refId!)).toHaveLength(1);
});

it('写入前重新读取记录：其间同一指标换了单位的，进入待处理', async () => {
  await useModels();
  const { upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm', 'Load limit is 35 N')]));
  model.special = (step) => {
    if (step !== 'terms') return undefined;
    const path = copy.path('domains/demo-hinge/records/knowledge/other.yaml');
    writeFileSync(path, stringify({ knowledge: [{ record_id: 'DK-BAS-900', kind: 'baseline', statement: '示例', conditions: '示例', metric: 'Wear限值', value: 5, unit: 'um', symptom_tags: [], related_records: [], sources: [`${refId}#第 1 页`], credibility: '示例', reviewed_by: null }] }));
    return undefined;
  };
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!).map((r) => r.value)).toEqual([35]);
  expect((await held())[0]).toMatchObject({ reason: expect.stringContaining('同一指标只用一种单位') });
});

it('以前上传、没有处理的文件能开始处理；原件丢了说明原因', async () => {
  await useModels();
  const { jobId, upload: { id, refId, path } } = await upload(Buffer.from('Wear limit is 0.2 mm\nLoad limit is 35 N\n'), 'note.txt', '以前的', false);
  expect(jobId).toBeNull();
  expect(await runNext(options())).toBeUndefined();
  const started = await processUpload(db, id);
  renameSync(copy.path(path!), `${copy.path(path!)}.away`);
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('找不到已保存的原件') });
  renameSync(`${copy.path(path!)}.away`, copy.path(path!));
  await retryJob(db, started!.jobId);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!).map((r) => r.sources[0])).toEqual([`${refId}#第 1 行`, `${refId}#第 2 行`]);
  expect(await processUpload(db, 999)).toBeNull();
});

const by = { by: '示例', on: '2026-12-25' };
const logs = async () => (await db.select().from(c.jobLogs)).map((l) => l.message).join('\n');
const rows = () => db.select().from(c.documentConclusions).orderBy(c.documentConclusions.id);

describe('发布前由模型复核', () => {
  /** 原文，拆出的结论，和人看了会说的话 */
  const WRONG = [
    ['Wear must not exceed 0.2 mm in use.', { statement: '磨损不得小于 0.2 mm', metric: '磨损限值', value: 0.2, unit: 'mm' }, '上下限写反'],
    ['The pin is not suitable for wet use.', { statement: '销轴适合在潮湿环境使用' }, '否定写反'],
    ['Dry running at 60 rpm is allowed.', { statement: '允许连续运转', conditions: '有润滑，60 rpm' }, '适用条件张冠李戴'],
    ['The cover is painted grey for looks.', { statement: '涂层能延长寿命' }, '原文没有说'],
  ] as const;
  const wrong = (attempt?: number) => ([line, said]: (typeof WRONG)[number]) => ({ kind: 'mechanism', conditions: '', ...said, quotes: [{ page: 1, text: line }], attempt });
  const document = () => upload(buildTestPdf([page(...WRONG.map(([line]) => line), 'Good limit is 5 mm')]));
  /** 只看结论和给出的原文，照上面的说法判断 */
  const careful = (said: Record<string, any>) => WRONG.find(([line, bad]) => said.结论 === bad.statement && said.所引的原文[0].text === line)?.[2] ?? null;
  const splitTo = (fix: (list: { id: string; problem: string; conclusion: Said }[]) => object[]) => {
    model.special = (step, prompt) => {
      if (step !== 'conclusions') return undefined;
      const failing = prompt.split('没有通过的结论：\n')[1];
      if (failing) return reply({ fixes: fix(JSON.parse(failing)) });
      return reply({ language: 'en', conclusions: [...WRONG.map(wrong()), { kind: 'baseline', statement: 'Good 的限值为 5 mm', metric: 'Good限值', value: 5, unit: 'mm', quotes: [{ page: 1, text: 'Good limit is 5 mm' }] }] });
    };
  };

  it('上下限写反、否定写反、条件错配、原文没有说的定性结论：重拆后仍不对的都不发布', async () => {
    await useModels();
    model.judge = careful;
    splitTo((list) => list.map(({ id, conclusion }) => ({ id, conclusions: [conclusion] })));
    const { jobId, upload: { refId } } = await document();
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(refId!).map((r) => r.statement)).toEqual(['Good 的限值为 5 mm']);
    expect((await held()).map((h) => h.reason).sort()).toEqual(WRONG.map(([, , why]) => `复核认为原文不支持：${why}`).sort());
    // 拆一次、改两次，合计 3 次；每次改完都再复核
    expect([model.count('conclusions'), model.count('knowledge_review')]).toEqual([3, 3]);
    const { prompt } = model.asked.find((a) => a.step === 'knowledge_review')!;
    // 给出所在页的上下文；不透露程序核对的过程
    expect(prompt).toContain('Plain remark a about');
    expect((await result(jobId!)).conclusions.filter((x) => x.reviewItemId)).toHaveLength(4);
  });

  it('带着理由重拆，改对了的照常发布；改完仍由程序核对', async () => {
    await useModels();
    model.judge = careful;
    const problems: string[] = [];
    splitTo((list) => list.map(({ id, problem, conclusion }) => {
      problems.push(problem);
      if (conclusion.statement === WRONG[0][1].statement) return { id, conclusions: [{ ...conclusion, statement: '磨损不超过 0.2 mm' }] };
      if (conclusion.statement === WRONG[1][1].statement) return { id, conclusions: [{ ...conclusion, statement: '销轴不适合在潮湿环境使用，寿命只有 7 h' }] };
      return { id, conclusions: [conclusion] };
    }));
    const { upload: { refId } } = await document();
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(problems[0]).toBe('复核认为原文不支持：上下限写反');
    expect(published(refId!).map((r) => r.statement).sort()).toEqual(['Good 的限值为 5 mm', '磨损不超过 0.2 mm']);
    expect((await held()).map((h) => h.reason).join()).toContain('7 h 不在引文里');
  });

  it('改的时候把引文也写错了：带着核对的意见再改，改对了照常发布', async () => {
    await useModels();
    model.judge = (said) => (said.结论 === 'Wear 的限值为 0.2 mm' ? '没有写明是上限' : null);
    let n = 0;
    model.special = (step, prompt) => {
      if (step !== 'conclusions' || !prompt.includes('没有通过的结论')) return undefined;
      const said = { kind: 'baseline', statement: 'Wear 不超过 0.2 mm', metric: 'Wear限值', value: 0.2, unit: 'mm' };
      return reply({ fixes: [{ id: 'K1', conclusions: [{ ...said, quotes: [{ page: 1, text: ++n === 1 ? 'Wear shall stay under 0.2 mm' : 'Wear limit is 0.2 mm' }] }] }] });
    };
    const { upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]));
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(model.asked.filter((a) => a.step === 'conclusions').at(-1)!.prompt).toContain('找不到，须逐字摘抄');
    expect(published(refId!).map((r) => r.statement)).toEqual(['Wear 不超过 0.2 mm']);
    expect([model.count('conclusions'), model.count('knowledge_review')]).toEqual([3, 2]);
  });

  it('拆的时候改了两次都不能用的，复核时不再改，合计仍是 3 次', async () => {
    await useModels();
    model.spoil = (said) => (String(said.statement).startsWith('Wrong') ? { ...said, value: 9 } : said);
    model.special = (step, prompt) => (step === 'conclusions' && prompt.includes('没有通过的结论') ? reply({ nothing: true }) : undefined);
    const { upload: { refId } } = await upload(buildTestPdf([page('Wrong limit is 8 mm', 'Wear limit is 0.2 mm')]));
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(refId!)).toHaveLength(1);
    expect(model.count('conclusions')).toBe(3);
  });

  it('漏答的再问一次，仍漏的不算通过，进入待处理', async () => {
    await useModels();
    model.judge = (said) => (String(said.结论).startsWith('Load') ? undefined : null);
    const { upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm', 'Load limit is 35 N')]));
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(refId!).map((r) => r.value)).toEqual([0.2]);
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('没有给出这一条的结果') }]);
    expect(model.count('knowledge_review')).toBe(2);
    expect(model.asked.filter((a) => a.step === 'knowledge_review').at(-1)!.prompt).not.toContain('Wear 的限值');
  });

  it('没设复核模型：停下说明，设好后重试，已经做完的不重做', async () => {
    await useModels(['conclusions', 'terms']);
    const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]));
    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('复核设计知识') });
    expect(model.asked).toEqual([]);
    await useModels(['knowledge_review']);
    await retryJob(db, jobId!);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(refId!)).toHaveLength(1);
  });

  it('复核中途中断：重跑只复核剩下的，不重拆，不重复发布', async () => {
    await useModels();
    const lines = Array.from({ length: 12 }, (_, i) => `Item${i + 1} limit is ${i + 1} mm`);
    const { jobId, upload: { refId } } = await upload(buildTestPdf([page(...lines)]));
    model.special = (step) => (step === 'knowledge_review' && model.count(step) > 1 ? failWith(401) : undefined);
    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('4 条结论没有复核完') });
    expect((await rows()).filter((x) => x.reviewed)).toHaveLength(8);
    expect(published(refId!)).toEqual([]);
    model.special = undefined;
    const before = model.asked.length;
    await retryJob(db, jobId!);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    const again = model.asked.slice(before);
    expect(again.map((a) => a.step)).toEqual(['knowledge_review', 'terms']);
    expect(again[0]!.prompt.split('要复核的结论')[1]).not.toMatch(/Item[1-8] /);
    expect(published(refId!).map((r) => r.value)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('同一个模型复核的标明，换了模型的不标', async () => {
    await useModels();
    const first = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]), 'a.pdf', '甲册');
    await runNext(options());
    expect((await result(first.jobId!)).conclusions).toMatchObject([{ sameModel: true }]);
    const [other] = await db.insert(c.modelSettings).values({ name: '乙', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-b' }).returning();
    await db.update(c.modelSteps).set({ modelId: other!.id }).where(eq(c.modelSteps.step, 'knowledge_review'));
    const second = await upload(buildTestPdf([page('Load limit is 35 N')]), 'b.pdf', '乙册');
    await runNext(options());
    expect((await result(second.jobId!)).conclusions).toMatchObject([{ sameModel: false }]);
  });

  it('复核一直答得不能用：第一次停下，再重试进入待处理，不发布', async () => {
    await useModels();
    const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]));
    model.special = (step) => (step === 'knowledge_review' ? reply({ nothing: 1 }) : undefined);
    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('没有复核完') });
    await retryJob(db, jobId!);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(refId!)).toEqual([]);
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('没有复核') }]);
  });
});

describe('单页始终处理不了', () => {
  const tooLong = () => Response.json({ choices: [{ finish_reason: 'length', message: { content: '{' } }] });
  it('写不完的页标为没有处理，其余照常发布；以后单独重试，已发布的不重复', async () => {
    await useModels();
    const { jobId, upload: { refId, id } } = await upload(buildTestPdf(['Wear limit is 0.2 mm', 'Load limit is 35 N', 'Gap limit is 3 mm', 'NoUnit limit is 5'].map((x) => page(x))));
    model.special = (step, prompt) => (step === 'conclusions' && prompt.split('要提炼的内容')[1]!.split('后一页的开头')[0]!.includes('Load limit') ? tooLong() : undefined);
    expect(await runNext(options())).toMatchObject({ state: 'done', problem: expect.stringContaining('第 2 页没有处理：没有拆成结论') });
    const first = published(refId!);
    expect(first.map((x) => x.value)).toEqual([0.2, 3]);
    expect(await held()).toHaveLength(1);
    expect((await result(jobId!)).failed).toEqual([{ no: 2, problem: expect.stringContaining('回答太长') }]);
    // 再试一次
    model.special = undefined;
    const before = model.asked.length;
    const again = await processUpload(db, id);
    expect(await runNext(options())).toMatchObject({ job: { id: again!.jobId }, state: 'done' });
    expect(model.asked.slice(before).map((a) => a.step)).toEqual(['conclusions', 'knowledge_review', 'terms']);
    expect(published(refId!).map((x) => x.value)).toEqual([0.2, 3, 35]);
    expect(published(refId!).slice(0, 2)).toEqual(first);
    expect(await held()).toHaveLength(1);
    await expect(processUpload(db, id)).rejects.toThrow('已经处理过');
  });

  it('对方不接受的图片：只跳过那一页；密钥不对时整个任务停下', async () => {
    await useModels();
    const picture = await scanned(page('x'));
    const { jobId, upload: { refId, id } } = await upload(buildTestPdf([page('Load limit is 35 N'), picture]));
    model.special = (step) => (step === 'scan' ? failWith(401) : undefined);
    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('第 2 页没有识别') });
    model.special = (step) => (step === 'scan' ? failWith(400) : undefined);
    await retryJob(db, jobId!);
    expect(await runNext(options())).toMatchObject({ state: 'done', problem: expect.stringContaining('第 2 页没有处理：没有识别') });
    expect(published(refId!)).toHaveLength(1);
    model.special = undefined;
    model.scans = [{ text: 'Wear limit is 0.2 mm' }];
    await processUpload(db, id);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(refId!).map((x) => x.value)).toEqual([35, 0.2]);
  }, 60_000);

  it('一开始就每页都不行：停下说明，不逐页花钱；再重试仍不行的跳过', async () => {
    await useModels();
    const picture = await scanned(page('x'));
    const { jobId, upload: { refId } } = await upload(buildTestPdf([page('Load limit is 35 N'), picture, picture, picture, picture]));
    model.special = (step) => (step === 'scan' ? failWith(400) : undefined);
    expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringMatching(/第 2–5 页没有识别.*核对这一步所选的模型/s) });
    expect(model.count('scan')).toBe(3);
    await retryJob(db, jobId!);
    expect(await runNext(options())).toMatchObject({ state: 'done', problem: expect.stringContaining('第 2–5 页没有处理') });
    expect(published(refId!)).toHaveLength(1);
  }, 60_000);

  it('同一页总是超时或对方出错：第三次跳过', async () => {
    await useModels();
    const { jobId, upload: { refId } } = await upload(buildTestPdf(['A', 'B', 'C', 'D', 'E'].map((x, i) => page(`${x} limit is ${i + 1} mm`))));
    model.special = (step, prompt) => (step === 'conclusions' && prompt.includes('【第 5 页') ? failWith(503) : undefined);
    for (let i = 0; i < 2; i++) {
      expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('第 5 页没有拆完') });
      await retryJob(db, jobId!);
    }
    expect(await runNext(options())).toMatchObject({ state: 'done', problem: expect.stringContaining('第 5 页没有处理') });
    expect(published(refId!)).toHaveLength(4);
  });
});

it('整份都读不出来的不留下；排除原因后重试从头再来', async () => {
  await useModels();
  const { jobId, upload: { refId, id } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm'), page('Load limit is 35 N')]));
  expect(await runNext(options({ pdf: { pageTimeout: 0 } }))).toMatchObject({ state: 'failed', problem: expect.stringContaining('没有一页读得出来') });
  expect(await db.select().from(c.documentPages).where(eq(c.documentPages.uploadId, id))).toEqual([]);
  await retryJob(db, jobId!);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  expect(published(refId!)).toHaveLength(2);
});

it('读一页存一页：中途重启后接着读，不从第 1 页重来；页数超过上限的不处理', async () => {
  await useModels(['terms']);
  const { jobId, upload: { id } } = await upload(buildTestPdf([1, 2, 3].map((n) => page(`A${n} limit is ${n} mm`))));
  expect(await runNext(options({ pdf: { pages: 2 } }))).toMatchObject({ state: 'failed', problem: expect.stringContaining('超过 2 页的上限') });
  await retryJob(db, jobId!);
  expect(await runNext(options())).toMatchObject({ state: 'failed' });
  // 还原成读到第 2 页时重启的样子
  await db.update(c.documentPages).set({ text: '已经读过' }).where(eq(c.documentPages.no, 1));
  await db.update(c.documentPages).set({ text: '', state: 'to_extract' }).where(eq(c.documentPages.no, 3));
  await retryJob(db, jobId!);
  await runNext(options());
  expect((await db.select().from(c.documentPages).where(eq(c.documentPages.uploadId, id)).orderBy(c.documentPages.no)).map((p) => [p.state, p.text.split('\n')[0]])).toEqual([['ready', '已经读过'], ['ready', 'A2 limit is 2 mm'], ['ready', 'A3 limit is 3 mm']]);
});

it('文字页上有图片的列出来；每页只有声明的扫描件送去识别', async () => {
  await useModels();
  const picture = await scanned(page('x'));
  const { jobId } = await upload(buildTestPdf([{ ...picture, ops: 'q 300 0 0 200 0 0 cm /Im1 Do Q', stamp: page('Load limit is 35 N') }]), 'a.pdf', '甲册');
  await runNext(options());
  expect((await result(jobId!)).pictures).toEqual([1]);
  expect(await logs()).toContain('第 1 页有图片，其中的文字没有识别');
  const notice = 'Licensed to the demo reader. Copying and sharing are not permitted.\n'.repeat(4);
  model.scans = Array.from({ length: 4 }, (_, i) => ({ text: `S${i} limit is ${i + 1} mm` }));
  const { upload: { refId } } = await upload(buildTestPdf(Array.from({ length: 4 }, () => ({ ...picture, ops: 'q 300 0 0 200 0 0 cm /Im1 Do Q', stamp: notice }))), 'b.pdf', '乙册');
  await runNext(options());
  expect(model.count('scan')).toBe(4);
  expect(published(refId!)).toHaveLength(4);
}, 60_000);

describe('与待发布的改动', () => {
  /** 甲册用到候选用语“油杯”，由此新增 */
  const first = async () => {
    await useModels();
    const { upload: { refId } } = await upload(buildTestPdf([page('Wear limit is 0.2 mm')]), 'a.pdf', '甲册');
    await runNext(options());
    return refId!;
  };
  const publishAll = async () => publishChanges({ db, root: copy.root }, (await listChanges(db)).checksum, by);
  const known = () => new Set([...readLibrary(copy.root).vocabularies.values()].flatMap((v) => v.terms.map((t) => t.id)));
  const formal = () => readLibrary(copy.root).vocabularies.get('demo-hinge')!.terms.find((t) => !t.candidate && t.kind === '零件')!;

  it('候选用语待并入时文档又用到它：发布后都换成并入的那一条', async () => {
    await first();
    const target = formal();
    await resolveTerm({ db, root: copy.root }, 'cup', { into: target.id, sameScope: true }, by);
    await upload(buildTestPdf([page('Load limit is 35 N')]), 'b.pdf', '乙册');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    // 还没有发布，仍是候选
    expect(known()).toContain('cup');
    expect((await rows()).map((x) => x.terms!.map((t) => t.id))).toEqual([['cup'], ['cup']]);
    // 模型还在答的时候发布
    model.special = async (step) => {
      if (step === 'terms') await publishAll();
      return undefined;
    };
    await upload(buildTestPdf([page('Gap limit is 3 mm')]), 'c.pdf', '丙册');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(known()).not.toContain('cup');
    expect((await rows()).map((x) => x.terms!.map((t) => t.id))).toEqual([[target.id], [target.id], [target.id]]);
  });

  it('候选用语待转正时文档又用到它：发布后成为正式用语，没有留下重复的', async () => {
    await first();
    await resolveTerm({ db, root: copy.root }, 'cup', { into: null, sameScope: false }, by);
    await upload(buildTestPdf([page('Load limit is 35 N')]), 'b.pdf', '乙册');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    await publishAll();
    const terms = [...readLibrary(copy.root).vocabularies.values()].flatMap((v) => v.terms).filter((t) => t.id === 'cup');
    expect(terms).toHaveLength(1);
    expect(terms[0]!.candidate).toBeFalsy();
    expect((await rows()).map((x) => x.terms!.map((t) => t.id))).toEqual([['cup'], ['cup']]);
  });

  it('专利重拆后不再用的候选用语，文档的结论还在用就不删', async () => {
    await first();
    const library = readLibrary(copy.root);
    const { record } = library.families[0]!.patents.find((p) => p.record.independent_claims.length)!;
    const before = structuredClone(record);
    before.independent_claims[0]!.elements[0]!.structure_terms = ['cup'];
    const dropped = (cited: string[]) => {
      const changes = new Map<string, string>();
      dropUnusedTerms(copy.root, library, changes, before, [], cited);
      return changes.size;
    };
    expect([dropped(await documentTermIds(db)), dropped([])]).toEqual([0, 1]);
  });

  /** 更正甲册的那一条，先不发布 */
  const correctFirst = async (refId: string) => {
    const id = published(refId)[0].record_id;
    await createReport(db, { targetId: id, description: '示例' } as Parameters<typeof createReport>[1], by);
    const [report] = await db.select().from(schema.errorReports);
    const row = async () => (await db.select().from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, id)))[0]!;
    const before = await row();
    expect(await correctKnowledge({ db, root: copy.root }, report!.id, { statement: 'Wear 在使用中的限值为 0.2 mm', conditions: before.conditions, note: '已核实', contentHash: before.contentHash }, by)).toEqual({ voided: false });
    return { row, before };
  };

  it('有待发布的更正时文档照常发布，更正仍未生效，以后照样能发布', async () => {
    const refId = await first();
    const { row, before } = await correctFirst(refId);
    const { upload: { refId: other } } = await upload(buildTestPdf([page('Load limit is 35 N')]), 'b.pdf', '乙册');
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(published(other!)).toHaveLength(1);
    expect([await row(), published(refId)[0].statement, (await listChanges(db)).changes.length]).toEqual([before, before.statement, 1]);
    await publishAll();
    expect((await row()).statement).toBe('Wear 在使用中的限值为 0.2 mm');
    expect(published(other!)).toHaveLength(1);
  });

  it('文档写好文件后进程被强行结束：还原后重跑，不重复、不丢，也不带出待发布的更正', async () => {
    const refId = await first();
    const { row, before } = await correctFirst(refId);
    const { jobId, upload: { refId: other } } = await upload(buildTestPdf([page('Load limit is 35 N', 'NoUnit limit is 5')]), 'b.pdf', '乙册');
    // 模型都问完，只差写入
    let free!: () => void;
    let holding: Promise<void> | undefined;
    model.special = async (step) => {
      if (step === 'terms') await new Promise<void>((taken) => { holding = withFetchLock(db, () => { taken(); return new Promise<void>((done) => { free = done; }); }); });
      return undefined;
    };
    await expect(runNext(options({ waitMs: 500 }))).rejects.toThrow(BusyError);
    free();
    await holding;
    model.special = undefined;
    const asked = model.asked.length;
    // 只让子进程在写好文件、还没提交时停住
    await db.execute(sql.raw(`create function hold_import() returns trigger language plpgsql as $$ begin
      if current_setting('application_name') = 'doomed' then perform pg_sleep(2); end if; return null; end $$;
      create trigger hold_import before insert on domain_vocabularies execute function hold_import()`));
    const child = `
      import { connect } from '@mech-design/server';
      import { runNext } from '@mech-design/wiki-compiler';
      await runNext({ db: connect().db, root: process.argv[1], tools: { sleep: async () => {} }, split: { secret: undefined, call: { fetch: () => { throw new Error('不应再调用模型'); } } } });`;
    try {
      const doomed = spawn(process.execPath, ['--input-type=module', '-e', child, copy.root], { cwd: REPO, env: { ...process.env, DATABASE_URL: url.href, PGAPPNAME: 'doomed' }, stdio: 'ignore' });
      const ended = new Promise((resolve) => { doomed.once('exit', (_code, signal) => resolve(signal)); });
      try {
        await vi.waitFor(() => expect(published(other!)).toHaveLength(1), { timeout: 15_000, interval: 20 });
      } finally {
        doomed.kill('SIGKILL');
      }
      expect(await ended).toBe('SIGKILL');
      expect([await inDb(other!), (await job(jobId!)).state, await db.$count(c.reviewItems)]).toEqual([0, 'running', 0]);
      await vi.waitFor(async () => expect(await runNext(options())).toMatchObject({ job: { id: jobId }, state: 'done' }), { timeout: 15_000 });
    } finally {
      await db.execute(sql.raw('drop trigger hold_import on domain_vocabularies; drop function hold_import()'));
    }
    expect(model.asked.length).toBe(asked);
    expect([published(other!).length, await inDb(other!), await db.$count(c.reviewItems), await db.$count(c.recordsCommits)]).toEqual([1, 1, 1, 0]);
    expect([await row(), published(refId)[0].statement, (await listChanges(db)).changes.length]).toEqual([before, before.statement, 1]);
  }, 60_000);
});
