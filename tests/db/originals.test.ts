import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Api, buildApp, collectionSchema as c, connect, type Db, hasPgroonga, migrateAll } from '@mech-design/server';
import type { Role } from '@mech-design/shared';
import { uploadFile } from '@mech-design/wiki-compiler';
import { Copy, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';
import { buildTestPdf } from '../pdf.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !(await hasPgroonga(admin.db)), collection: true });
  copy = new Copy(db);
  await copy.save();
});
afterAll(async () => {
  await copy?.disposeFresh();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const ask = async (path: string, { role = 'platform_lead', root = copy.root, payload }: { role?: Role; root?: string | undefined; payload?: object } = {}) => {
  const app = signedIn(buildApp({ db, root, collection: true, runsJobs: true, uploadFile: (input, by) => uploadFile({ db, root: copy.root, runsJobs: true }, input, by) }), db, role);
  try {
    return await app.inject({ method: payload ? 'POST' : 'GET', url: `/api/${path}`, ...(payload ? { payload } : {}) });
  } finally {
    await app.close();
  }
};
const US = 'patents/US90000001';
const put = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(copy.root, path)), { recursive: true });
  writeFileSync(join(copy.root, path), content);
};
/** 改记录里写的原件路径 */
const pointTo = async (raw: string | undefined) => {
  copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { if (raw) d.raw_file = raw; else delete d.raw_file; });
  await copy.save();
};

it('专利原件：能看知识库的都能看，HTML 不能运行脚本，PDF 照常打开', async () => {
  const text = await ask(`${US}/original`, { role: 'engineer' });
  expect([text.statusCode, text.headers['content-type'], text.headers['x-content-type-options']]).toEqual([200, 'text/plain; charset=utf-8', 'nosniff']);
  expect((await ask(US, { role: 'engineer' })).json<Api['patent']>().original).toBe('txt');

  const page = '<html><script>alert(1)</script><p>原文</p></html>';
  put(`originals/patents/page.html`, page);
  await pointTo('originals/patents/page.html');
  const html = await ask(`${US}/original`);
  expect(html.body).toBe(page);
  const policy = String(html.headers['content-security-policy']);
  expect(policy).toMatch(/^sandbox;/);
  expect(policy).toContain("default-src 'none'");
  expect(policy).not.toMatch(/allow-scripts|script-src/);

  // 通用资料目录里的，路径从 common/ 写起
  put('originals/patents/page.pdf', buildTestPdf(['A hinge']));
  await pointTo('originals/patents/page.pdf');
  const pdf = await ask(`${US}/original`);
  expect([pdf.statusCode, pdf.headers['content-type']]).toEqual([200, 'application/pdf']);
  expect(String(pdf.headers['content-security-policy'])).not.toContain('sandbox');
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
});

it('没有记下原件、文件不在、路径指到原件目录以外的，都当作没有保存', async () => {
  put('secret.txt', '不是原件');
  put('records/secret.txt', '不是原件');
  rmSync(join(copy.root, `originals/patents/link.txt`), { force: true });
  symlinkSync(join(copy.root, 'secret.txt'), join(copy.root, `originals/patents/link.txt`));
  put(`originals/patents/page.svg`, '<svg/>');
  for (const path of [undefined, 'originals/patents/missing.html', 'originals/patents/link.txt', 'secret.txt', 'originals/patents/page.svg']) {
    await pointTo(path);
    expect([path, (await ask(`${US}/original`)).statusCode, (await ask(US)).json<Api['patent']>().original]).toEqual([path, 404, null]);
  }
  // 写入时会拒绝 ..；即使库里已有，也不读
  await db.execute(sql`update library_records set content = jsonb_set(content::jsonb, '{raw_file}', '"raw/../secret.txt"')::json where kind = 'patent' and id = 'US90000001'`);
  expect((await ask(`${US}/original`)).statusCode).toBe(404);
  for (const id of ['NOPE', '..%2F..%2Fsecret.txt']) expect((await ask(`patents/${id}/original`)).statusCode).toBe(404);
  await pointTo('originals/patents/US9000001B2.txt');
  expect((await ask(`${US}/original`)).statusCode).toBe(200);
});

it('没有指明原件目录时照常打开专利页，只是没有原件', async () => {
  const app = signedIn(buildApp({ db }), db);
  const r = await app.inject({ url: `/api/${US}` });
  expect([r.statusCode, r.json().original]).toEqual([200, null]);
  expect((await app.inject({ url: `/api/${US}/original` })).statusCode).toBe(404);
  await app.close();
});

it('上传的文件：任务里能看到是哪个文件，原件和提取的文字只有平台负责人能看', async () => {
  const bytes = buildTestPdf(['Pin length ratio']);
  const sent = await ask('uploads', { payload: { kind: 'handbook', fileName: '合页 (设计).pdf', contentBase64: bytes.toString('base64'), title: '合页设计手册', authorOrPublisher: '示例出版社', edition: '2025' } });
  expect(sent.statusCode).toBe(200);
  const { jobId, upload } = sent.json<Api['uploadCreated']>();
  const job = (await ask(`jobs/${jobId}`)).json<Api['job']>();
  expect(job.file).toMatchObject({ id: upload.id, fileName: '合页 (设计).pdf', kind: 'handbook', title: '合页设计手册', original: 'pdf' });
  expect(job.file).not.toHaveProperty('path');
  expect(job.patents).toEqual([]);

  const file = await ask(`uploads/${upload.id}/original`);
  expect(file.rawPayload.equals(bytes)).toBe(true);
  expect(file.headers['content-disposition']).toBe(`inline; filename*=UTF-8''${encodeURIComponent('合页 ')}%28${encodeURIComponent('设计')}%29.pdf`);
  await db.insert(c.documentPages).values([{ uploadId: upload.id, no: 1, text: '销轴', state: 'ready' }, { uploadId: upload.id, no: 2, text: '', state: 'to_scan', scanned: true }]);
  expect((await ask(`uploads/${upload.id}/pages`)).json()).toEqual([{ no: 1, text: '销轴', scanned: false }]);
  for (const role of ['engineer', 'rd_lead'] as const) for (const what of ['original', 'pages']) expect((await ask(`uploads/${upload.id}/${what}`, { role })).statusCode).toBe(403);
  expect((await ask('uploads/999999/original')).statusCode).toBe(404);
  expect((await ask('uploads/x/original')).statusCode).toBe(400);
});

it('菜单旁的数字：失败的任务归到所属的页，关闭的不计', async () => {
  const badges = async () => (await ask('badges')).json<Api['badges']>();
  const before = await badges();
  const failed = (kind: 'fetch' | 'status' | 'document' | 'split' | 'upload' | 'summary') => ({ kind, request: `X-${kind}`, state: 'failed' as const, step: 'fetch' as const });
  const rows = await db.insert(c.ingestJobs).values([failed('fetch'), failed('status'), failed('document'), failed('split')]).returning();
  expect(await badges()).toEqual({ ...before, fetch: before.fetch + 2, upload: before.upload + 1, review: before.review + 1 });
  await db.update(c.ingestJobs).set({ state: 'closed' }).where(eq(c.ingestJobs.id, rows[0]!.id));
  expect((await badges()).fetch).toBe(before.fetch + 1);
  // 只上传过、没有抓取过的，写摘要没有成功也要看得到
  await db.insert(c.ingestJobs).values([{ ...failed('upload'), familyId: 'FAM-X', state: 'done' }, { ...failed('summary'), request: 'FAM-X', familyId: 'FAM-X', step: 'summary' }]);
  expect((await badges()).fetch).toBe(before.fetch + 2);
  expect((await ask('badges', { role: 'engineer' })).statusCode).toBe(403);
});
