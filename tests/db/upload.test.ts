import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, migrateAll } from '@mech-design/server';
import { MODEL_STEPS } from '@mech-design/shared';
import {
  createManualKnowledge, fetchNow, importLibrary, importPatentList, type JobOptions, readLibrary, runNext, uploadFile,
} from '@mech-design/wiki-compiler';
import { Copy, DOMAIN } from '../library.ts';
import { Model } from '../model.ts';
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
let model: Model;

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
  await db.execute(sql`truncate uploaded_files, data_sources, background_problems, ingest_jobs, job_logs, legal_status_checks, fetch_attempts, raw_files, pending_fetches, unplaced_families, model_settings, model_steps restart identity cascade`);
  await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
  copy = new Copy();
  site = new Site(sampleApps());
  model = new Model();
  await importLibrary(db, readLibrary(copy.root));
});
afterEach(() => copy.dispose());

async function useModels() {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values(MODEL_STEPS.map((step) => ({ step, modelId: row!.id })));
}
const options = (): JobOptions => ({ db, root: copy.root, tools: { fetch: site.fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } } });

async function call<T = any>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  { payload, runsJobs = true }: { payload?: object; runsJobs?: boolean } = {},
): Promise<{ status: number; body: T }> {
  const server = buildApp({
    db,
    collection: true,
    runsJobs,
    uploadFile: (input) => uploadFile({ db, root: copy.root, runsJobs }, input),
    importPatentList: (input) => importPatentList({ db, root: copy.root, runsJobs }, input),
    createManualKnowledge: (input) => createManualKnowledge({ db, root: copy.root }, input),
  });
  try {
    const r = await server.inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload: payload ?? {} }) });
    return { status: r.statusCode, body: r.json<T>() };
  } finally {
    await server.close();
  }
}

it('上传 PDF、HTML、TXT 文件并按校验值去重，不支持的格式和缺必填项报错', async () => {
  const pdfBytes = buildTestPdf(['Pin length ratio <= 8']);
  const rPdf = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'hinge-guide.pdf',
      contentBase64: pdfBytes.toString('base64'),
      title: '铰链设计手册',
      authorOrPublisher: '示例出版社',
      edition: '2025',
    },
  });
  expect(rPdf.status).toBe(200);
  expect(rPdf.body.jobId).toBeNull();
  expect(rPdf.body.upload.refId).toBe('REF-001');
  expect(existsSync(copy.path(rPdf.body.upload.path!))).toBe(true);

  const rHtml = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'paper',
      fileName: 'friction.html',
      contentBase64: Buffer.from('<html><body><p>Friction study</p></body></html>').toString('base64'),
      title: '摩擦机理研究',
      authorOrPublisher: '示例期刊',
      edition: '2024',
    },
  });
  expect(rHtml.status).toBe(200);
  expect(rHtml.body.upload.refId).toBe('REF-002');

  const rTxt = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'common',
      kind: 'standard',
      fileName: 'iso-note.txt',
      contentBase64: Buffer.from('Standard tolerance rule').toString('base64'),
      title: '通用公差标准',
      authorOrPublisher: 'ISO',
      edition: '2023',
    },
  });
  expect(rTxt.status).toBe(200);
  expect(rTxt.body.upload.refId).toBe('REF-003');

  // 厂商资料只登记链接不传文件
  const rLink = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'product_literature',
      title: '厂商样册',
      authorOrPublisher: '示例厂',
      edition: '2025',
      url: 'https://vendor.example.test/hinge-catalog',
    },
  });
  expect(rLink.status).toBe(200);
  expect(rLink.body.upload.refId).toBe('REF-004');
  // 同一链接不重复登记
  const dupLink = await call('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'product_literature',
      title: '重复样册',
      authorOrPublisher: '示例厂',
      edition: '2025',
      url: 'https://vendor.example.test/hinge-catalog',
    },
  });
  expect(dupLink.status).toBe(400);
  expect(dupLink.body.message).toContain('已经登记过');

  // 同一文件改名重复上传：按 SHA-256 拦截，不重复保存
  const dupFile = await call('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'renamed-copy.pdf',
      contentBase64: pdfBytes.toString('base64'),
      title: '重复手册',
      authorOrPublisher: '示例出版社',
      edition: '2025',
    },
  });
  expect(dupFile.status).toBe(400);
  expect(dupFile.body.message).toContain('已有同一文件');

  // 不支持的扩展名报错
  const badExt = await call('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'photo.png',
      contentBase64: Buffer.from('not image').toString('base64'),
      title: '图片',
      authorOrPublisher: '作者',
      edition: '2025',
    },
  });
  expect(badExt.status).toBe(400);
  expect(badExt.body.message).toContain('不支持这种文件格式');

  // 伪造 PDF 扩展名（实际是纯文本）报错
  const fakePdf = await call('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'fake.pdf',
      contentBase64: Buffer.from('plain text masquerading as pdf').toString('base64'),
      title: '假 PDF',
      authorOrPublisher: '作者',
      edition: '2025',
    },
  });
  expect(fakePdf.status).toBe(400);
  expect(fakePdf.body.message).toContain('不是有效的 PDF');

  // 缺必填项报错
  const missingTitle = await call('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'another.txt',
      contentBase64: Buffer.from('unique text').toString('base64'),
      authorOrPublisher: '作者',
      edition: '2025',
    },
  });
  expect(missingTitle.status).toBe(400);

  // 列表应正好有 4 条有效记录
  const listed = await call<Api['uploads']>('GET', 'uploads');
  expect(listed.status).toBe(200);
  expect(listed.body).toHaveLength(4);
});

it('上传专利原件（TXT、HTML 与 PDF）按专利号走专利流程，能补上没取到的原文并拆解发布', async () => {
  await useModels();
  // 先抓家族，故意让 JP7000001B2 和 DE102020000001B4 取不到原文
  const fetched = await fetchNow({ ...options(), pretendMissing: ['JP7000001B2', 'DE102020000001B4'] }, 'US10000001B2', { domain: 'demo-hinge', slots: ['pin_joint'] });
  expect(fetched.state).toBe('done');
  const beforeJp = (await db.execute<{ s: string }>(sql`select parse_state as s from patent_documents where doc_id = 'JP2019000001'`)).rows[0]?.s;
  const beforeDe = (await db.execute<{ s: string }>(sql`select parse_state as s from patent_documents where doc_id = 'DE102020000001.2'`)).rows[0]?.s;
  expect([beforeJp, beforeDe]).toEqual(['not_fetched', 'not_fetched']);

  // runsJobs: false（如 --demo）不能提交专利原件
  const blockedDemo = await call('POST', 'uploads', {
    runsJobs: false,
    payload: {
      domain: 'demo-hinge',
      kind: 'patent',
      fileName: 'JP7000001B2.txt',
      contentBase64: Buffer.from('test').toString('base64'),
      publication: 'JP7000001B2',
    },
  });
  expect(blockedDemo.status).toBe(400);
  expect(blockedDemo.body.message).toContain('不运行任务');

  // 上传 JP7000001B2 的 TXT 原件补齐原文（即使停用在线数据源也能补齐）
  await db.update(c.dataSources).set({ state: 'disabled' });
  const jpTxt = [
    '蝶番構造',
    '特許請求の範囲',
    '【請求項１】第１葉板と、第２葉板と、これらを連結するピンとを備える蝶番。',
    '【請求項２】請求項１に記載の蝶番において、ピンに減衰スリーブを有する蝶番。',
    '明細書',
    '減衰スリーブは葉板の回動を緩やかにする。',
  ].join('\n');
  const up = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'patent',
      fileName: 'JP7000001B2.txt',
      contentBase64: Buffer.from(jpTxt, 'utf8').toString('base64'),
      publication: 'JP 7000001 B2',
    },
  });
  expect(up.status).toBe(200);
  expect(up.body.jobId).toBeGreaterThan(0);

  // 同一专利原件不能重复上传
  const dup = await call('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'patent',
      fileName: 'JP7000001B2-copy.txt',
      contentBase64: Buffer.from(jpTxt, 'utf8').toString('base64'),
      publication: 'JP7000001B2',
    },
  });
  expect(dup.status).toBe(400);
  expect(dup.body.message).toContain('已有同一文件');

  // 运行后台任务：补齐原文 → 发布 → 拆解与复核 → 发布拆解结果
  const result = await runNext(options());
  expect(result).toMatchObject({ state: 'done' });
  const after = (await db.execute<{ s: string }>(sql`select parse_state as s from patent_documents where doc_id = 'JP2019000001'`)).rows[0]?.s;
  expect(after).toBe('elements_done');
  const pending = await db.select().from(c.pendingFetches).where(eq(c.pendingFetches.publication, 'JP7000001B2'));
  expect(pending).toEqual([]);
  const rec = parse(readFileSync(copy.path(`${DOMAIN}/records/patents/FAM-US16000001/JP2019000001.yaml`), 'utf8'));
  expect(rec.raw_file).toMatch(/^raw\/patents\/JP7000001B2\.upload\./);

  // 再用 Google Patents 格式 HTML 补齐 DE102020000001B4
  const deHtml = site.page('DE102020000001B4', 'de')!;
  const upDe = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'patent',
      fileName: 'DE102020000001B4.html',
      contentBase64: Buffer.from(deHtml, 'utf8').toString('base64'),
      publication: 'DE102020000001B4',
    },
  });
  expect(upDe.status).toBe(200);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  const afterDe = (await db.execute<{ s: string }>(sql`select parse_state as s from patent_documents where doc_id = 'DE102020000001.2'`)).rows[0]?.s;
  expect(afterDe).toBe('elements_done');

  // 再测试直接上传一个全新的 PDF 专利原件（库里尚无此家族）
  const newPdf = buildTestPdf([
    'Soft Close Hinge\nClaims\n1. A hinge comprising a pin, two leaves, and a friction ring.\n2. The hinge of claim 1, wherein the friction ring is polymer.',
    'Description\nThe friction ring damps the motion of the leaves.',
  ]);
  const upNew = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'patent',
      fileName: 'US11999999B2.pdf',
      contentBase64: newPdf.toString('base64'),
      publication: 'US11999999B2',
      slots: ['pin_joint'],
    },
  });
  expect(upNew.status).toBe(200);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  const newState = (await db.execute<{ s: string }>(sql`select parse_state as s from patent_documents where doc_id = 'US11999999B2'`)).rows[0]?.s;
  expect(newState).toBe('elements_done');

  // 上传坏专利原件（中国专利给英文机器翻译）：任务失败并明确写明原因
  const badPatent = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'patent',
      fileName: 'CN199999999B.txt',
      contentBase64: Buffer.from('Claims\n1. A hinge with a pin.', 'utf8').toString('base64'),
      publication: 'CN199999999B',
      slots: ['pin_joint'],
    },
  });
  expect(badPatent.status).toBe(200);
  const badResult = await runNext(options());
  expect(badResult).toMatchObject({ state: 'failed', problem: expect.stringContaining('机器翻译') });
});

it('导入专利号清单批量排队抓取，非法号码和停用数据源时报错', async () => {
  await useModels();
  // 非法专利号整体报错不排队
  const bad = await call('POST', 'uploads/patent-list', {
    payload: { domain: 'demo-hinge', numbers: 'US10000001B2\nBAD-NUM', query: 'USPTO: hinge' },
  });
  expect(bad.status).toBe(400);
  expect(bad.body.message).toContain('BAD-NUM');
  expect(await db.select().from(c.ingestJobs)).toHaveLength(0);

  // 数据源停用时报错
  await db.update(c.dataSources).set({ state: 'disabled' });
  const disabled = await call('POST', 'uploads/patent-list', {
    payload: { domain: 'demo-hinge', numbers: 'US10000001B2', query: 'USPTO: hinge' },
  });
  expect(disabled.status).toBe(400);
  expect(disabled.body.message).toContain('没有启用的数据源');

  // 启用后导入带重复项的清单：自动去重并排队执行，日志保留检索式
  await db.update(c.dataSources).set({ state: 'enabled' });
  const imported = await call<Api['patentListImported']>('POST', 'uploads/patent-list', {
    payload: { domain: 'demo-hinge', slots: ['pin_joint'], numbers: 'US10000001B2, us10000001b2', query: 'USPTO: hinge AND pin' },
  });
  expect(imported.status).toBe(200);
  expect(imported.body.jobs).toHaveLength(1);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  const { body: job } = await call<Api['job']>('GET', `jobs/${imported.body.jobs[0]!.id}`);
  expect(job.logs.some((l) => l.message.includes('检索式：USPTO: hinge AND pin'))).toBe(true);
});

it('手工录入设计知识：校验必填项和来源编号，通过后立即发布并在门户可见', async () => {
  // 先上传一份手册，取得 REF-001
  const up = await call<Api['uploadCreated']>('POST', 'uploads', {
    payload: {
      domain: 'demo-hinge',
      kind: 'handbook',
      fileName: 'guide.txt',
      contentBase64: Buffer.from('Pin ratio <= 8').toString('base64'),
      title: '铰链设计手册',
      authorOrPublisher: '示例出版社',
      edition: '2025',
    },
  });
  const refId = up.body.upload.refId!;

  // 来源编号不存在 -> 拒绝保存
  const missingSource = await call('POST', 'knowledge/manual', {
    payload: {
      domain: 'demo-hinge',
      kind: 'mechanism',
      statement: '阻尼套减缓摆动',
      conditions: '带阻尼套',
      sourceRef: 'NO-SUCH-SOURCE',
      sourceAnchor: '1',
    },
  });
  expect(missingSource.status).toBe(400);
  expect(missingSource.body.message).toContain('不存在');

  // 引用非专利文件没填页码 -> 拒绝保存
  const missingPage = await call('POST', 'knowledge/manual', {
    payload: {
      domain: 'demo-hinge',
      kind: 'baseline',
      statement: '长径比不大于 8',
      conditions: '常规铰链',
      value: 8,
      unit: '1',
      metric: 'pin_length_ratio',
      sourceRef: refId,
    },
  });
  expect(missingPage.status).toBe(400);
  expect(missingPage.body.message).toContain('页码或章节');

  // 引用已入库专利但权利要求号不存在 -> 拒绝保存
  const existingDoc = readLibrary(copy.root).families[0]!.patents[0]!.record.doc_id;
  const badClaim = await call('POST', 'knowledge/manual', {
    payload: {
      domain: 'demo-hinge',
      kind: 'mechanism',
      statement: '结论',
      conditions: '条件',
      sourceRef: existingDoc,
      sourceAnchor: '99',
    },
  });
  expect(badClaim.status).toBe(400);
  expect(badClaim.body.message).toContain('没有权利要求 99');

  // 正常录入：1) 引用上传文件的定量基线
  const okFile = await call<Api['manualKnowledgeCreated']>('POST', 'knowledge/manual', {
    payload: {
      domain: 'demo-hinge',
      kind: 'baseline',
      slot: 'pin_joint',
      statement: '销轴长径比不大于 8',
      conditions: '钢制销轴',
      value: 8,
      unit: '1',
      metric: 'pin_length_ratio',
      sourceRef: refId,
      sourceAnchor: 'p.12',
    },
  });
  expect(okFile.status).toBe(200);
  expect(okFile.body.recordId).toBe('DK-MAN-001');
  expect(okFile.body.source).toBe(`${refId}#p.12`);

  // 正常录入：2) 引用已入库专利说明书的失效模式（严重度留空）
  const okPatent = await call<Api['manualKnowledgeCreated']>('POST', 'knowledge/manual', {
    payload: {
      domain: 'demo-hinge',
      kind: 'failure_mode',
      slot: 'pin_joint',
      statement: '销轴磨损导致摆动卡滞',
      conditions: '高频开合',
      requiredMeasure: '说明耐磨衬套材料与润滑方式',
      severity: null,
      sourceRef: existingDoc,
    },
  });
  expect(okPatent.status).toBe(200);
  expect(okPatent.body.recordId).toBe('DK-MAN-002');
  expect(okPatent.body.source).toBe(`${existingDoc}#description`);

  // 立刻在门户设计知识接口可见，且出处名称与专利链接完整
  const knowledge = await call<Api['knowledge']>('GET', 'knowledge');
  const k1 = knowledge.body.find((k) => k.recordId === 'DK-MAN-001');
  const k2 = knowledge.body.find((k) => k.recordId === 'DK-MAN-002');
  expect(k1?.links).toEqual([{ docId: null, claimNo: null, label: '铰链设计手册 p.12' }]);
  expect(k2?.links[0]?.docId).toBe(existingDoc);

  // manual-sources 接口包含刚上传的 REF-001 和已有专利
  const sources = await call<Api['manualSources']>('GET', 'manual-sources');
  expect(sources.body.references.some((r) => r.refId === refId)).toBe(true);
  expect(sources.body.patents.some((p) => p.docId === existingDoc)).toBe(true);
});
