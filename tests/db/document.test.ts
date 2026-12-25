import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { BusyError, collectionSchema as c, connect, type Db, getJob, hasPgroonga, listTerms, migrateAll, processUpload, reservedRecordIds, retryJob, withFetchLock } from '@mech-design/server';
import { importLibrary, type JobOptions, readLibrary, runNext, uploadFile } from '@mech-design/wiki-compiler';
import { DocumentModel, failWith, reply, type Said } from '../document-model.ts';
import { Copy } from '../library.ts';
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
  await db.execute(sql`truncate document_pages, document_conclusions, review_items, uploaded_files, record_changes, releases, ingest_jobs, job_logs, model_settings, model_steps restart identity cascade`);
  copy = new Copy();
  model = new DocumentModel();
  await importLibrary(db, readLibrary(copy.root));
});
afterEach(() => copy.dispose());

async function useModels(steps: ('scan' | 'conclusions' | 'terms')[] = ['scan', 'conclusions', 'terms']) {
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
  await useModels(['conclusions', 'terms']);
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
  await useModels(['conclusions', 'terms']);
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
  const failure = (said: Said, slots: string[]) => ({ ...said, kind: 'failure_mode', slots, required_measure: '更换销轴', severity: '高' });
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
  await db.update(c.documentConclusions).set({ reviewItemId: null });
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
