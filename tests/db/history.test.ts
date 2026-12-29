// 修改历史、恢复到以前的一版，以及在页面上导出和导入记录文件
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { type Api, collectionSchema, connect, type Db, hasPgroonga, migrateAll, schema } from '@mech-design/server';
import type { Role } from '@mech-design/shared';
import { auditTables, type Changes, commitRecords, loadLibrary, openLibrary, recordKey, remove, unpack, withRecords } from '@mech-design/wiki-compiler';
import { portalApp } from '../../scripts/portal-app.ts';
import { Copy, DOMAIN, FAMILY } from '../library.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const search = await hasPgroonga(admin.db);
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const LEAD = 'platform_lead';
const [KNOWN, STRUCTURE, PATENT] = ['DK-DEMO-001', 'ST-DEMO-001', 'US90000001'];
const BASICS = `${DOMAIN}/records/knowledge/basics.yaml`;
const US = `${FAMILY}/${PATENT}.yaml`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let app: ReturnType<typeof portalApp>;
const place = () => ({ db, root: copy.root });

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${name}` }).href));
  await migrateAll(db, { withoutSearch: !search, collection: true });
});
beforeEach(async () => {
  copy = new Copy();
  await db.execute(sql`truncate library_records, library_history, library_state, patent_documents, patent_coverage, design_knowledge, domain_vocabularies, wiki_pages, record_changes, releases, ingest_jobs, error_reports restart identity cascade`);
  await openLibrary(place());
  app = portalApp({ db, root: copy.root, runsJobs: false });
});
afterEach(async () => {
  await app.close();
  copy.dispose();
});
afterAll(async () => {
  await close();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const call = async (method: 'GET' | 'POST' | 'DELETE', path: string, payload: object = {}, role: Role = LEAD) => {
  const r = await signedIn(app, db, role).inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload }) });
  return { status: r.statusCode, body: r.json() };
};
const ok = async <T = any>(...args: Parameters<typeof call>): Promise<T> => {
  const { status, body } = await call(...args);
  expect([status, body.message]).toEqual([200, undefined]);
  return body;
};
const contentOf = async (id: string, kind: 'patent' | 'knowledge' | 'coverage' | 'text' = 'knowledge') => (await loadLibrary(place())).records.get(recordKey(kind, id))?.content as any;
/** 直接改一条记录，相当于任务或别的页面改的 */
const change = (kind: 'patent' | 'knowledge' | 'coverage' | 'text' | 'domain', id: string, alter: (content: any) => void, origin: { by?: string; jobId?: number; action?: string } = { by: '甲' }) =>
  withRecords(db, async (alive) => {
    const library = await loadLibrary(place());
    const now = library.records.get(recordKey(kind, id))!;
    const content = structuredClone(now.content);
    alter(content);
    await commitRecords({ ...place(), alive }, library, new Map([[recordKey(kind, id), { ...now, content }]]), { action: '示例', ...origin, words: { action: '示例', untouched: '没有变' } });
  });
const drop = (kind: 'knowledge' | 'coverage', id: string) => withRecords(db, async (alive) => {
  const library = await loadLibrary(place());
  const changes: Changes = new Map();
  remove(changes, library, kind, id);
  await commitRecords({ ...place(), alive }, library, changes, { by: '甲', words: { action: '删除', untouched: '没有变' } });
});
const history = (kind: string, id: string) => ok<Api['recordHistory']>('GET', `history/${kind}/${encodeURIComponent(id)}`);
const list = (query = '') => ok<Api['history']>('GET', `history?${query}`);
const restore = async (kind: string, id: string, at = -1) => {
  const { basis, versions } = await history(kind, id);
  return call('POST', `history/${versions.at(at)!.id}/restore`, { basis });
};
const publish = async () => call('POST', 'changes/publish', { checksum: (await ok<Api['changes']>('GET', 'changes')).checksum });

describe('修改历史', () => {
  it('第一次导入的不逐条列；以后每次改动列出时间、由谁和改了哪几项', async () => {
    expect(await list()).toEqual({ rows: [], more: false });
    await change('knowledge', KNOWN, (k) => { k.conditions = '单边间隙'; });
    const [job] = await db.insert(collectionSchema.ingestJobs).values({ kind: 'split', request: PATENT, state: 'done', step: 'split' }).returning({ id: collectionSchema.ingestJobs.id });
    await change('patent', PATENT, (p) => { p.independent_claims[0].elements[0].feature = '换了说法'; }, { jobId: job!.id });
    await change('patent', PATENT, (p) => { p.scope_vs_us = '相同'; }, { jobId: 999 });
    const { rows } = await list();
    expect(rows.map((r) => [r.kind, r.recordId, r.by, r.jobId, r.jobExists, r.changed])).toEqual([
      ['patent', PATENT, null, 999, false, '与美国版相比'],
      ['patent', PATENT, null, job!.id, true, '权利要求 1 技术特征 US-C1-F1'],
      ['knowledge', KNOWN, '甲', null, false, '适用条件'],
    ]);
    expect(Date.now() - Date.parse(rows[0]!.at)).toBeLessThan(60_000);
    const ids = async (query: string) => (await list(query)).rows.map((r) => r.recordId);
    expect([await ids('who=person'), await ids('q=dk-demo'), await ids(`q=${encodeURIComponent('任务 999')}`), await ids(`q=${encodeURIComponent('甲')}`), await ids(`q=${encodeURIComponent('没有这个')}`), await ids(`before=${rows[1]!.id}`)]).toEqual([[KNOWN], [KNOWN], [PATENT], [KNOWN], [], [KNOWN]]);
    expect((await call('GET', 'history?before=x')).status).toBe(400);
  });
  it('一条记录列出每次改前改后；删掉的也看得到，按以前的内容能找到', async () => {
    const before = (await contentOf(KNOWN)).conditions;
    await change('knowledge', KNOWN, (k) => { k.conditions = '单边间隙'; });
    const { versions, title } = await history('knowledge', KNOWN);
    expect(versions.map((v) => [v.state, v.differences])).toEqual([
      ['now', [{ label: '适用条件', before, after: '单边间隙' }]],
      ['restorable', [{ label: '内容', before: null, after: title }]],
    ]);
    expect(versions[1]!.preview).toEqual([{ label: '适用条件', before: '单边间隙', after: before }]);
    const { statement } = await contentOf(STRUCTURE);
    await drop('knowledge', STRUCTURE);
    expect((await list(`q=${encodeURIComponent(statement)}`)).rows.map((r) => [r.action, r.title, r.changed])).toEqual([['删除', statement, '内容']]);
    expect((await history('knowledge', STRUCTURE)).versions.map((v) => v.state)).toEqual([null, 'restorable']);
    expect((await call('GET', 'history/knowledge/DK-NONE')).status).toBe(404);
    expect((await call('GET', `history/other/${KNOWN}`)).status).toBe(404);
  });
  it('专利连同它的原文合成一条；多于一页时可以看更早的', async () => {
    await change('text', PATENT, (t) => { t.description += '补上一段'; }, { jobId: 1 });
    expect((await list()).rows.map((r) => [r.kind, r.recordId, r.changed])).toEqual([['patent', PATENT, '原文']]);
    expect((await history('patent', PATENT)).versions[0]!.differences.map((d) => d.label)).toEqual(['说明书']);
    const [row] = await db.select().from(schema.libraryHistory).where(eq(schema.libraryHistory.recordId, KNOWN));
    const { id: _, ...rest } = row!;
    await db.insert(schema.libraryHistory).values(Array.from({ length: 100 }, (_x, i) => ({ ...rest, revision: 10 + i })));
    const first = await list();
    expect([first.rows.length, first.more]).toEqual([100, true]);
    expect((await list(`before=${first.rows.at(-1)!.id}`))).toMatchObject({ rows: [{ recordId: PATENT }], more: false });
  });
  it('只有平台负责人能看和恢复', async () => {
    for (const role of ['engineer', 'rd_lead'] as const) for (const [method, path] of [['GET', 'history'], ['GET', `history/knowledge/${KNOWN}`], ['POST', 'history/1/restore'], ['GET', 'library'], ['POST', 'library/export'], ['POST', 'library/compare'], ['POST', 'library/import']] as const) expect((await call(method, path, {}, role)).status).toBe(403);
  });
});

describe('恢复到以前的一版', () => {
  it('先列入待发布，发布后生效，以前的核对作废；历史记下是恢复、由谁、哪一版', async () => {
    const before = await contentOf(KNOWN);
    await change('knowledge', KNOWN, (k) => { k.conditions = '改错了'; });
    expect(await restore('knowledge', KNOWN)).toMatchObject({ status: 200 });
    expect((await contentOf(KNOWN)).conditions).toBe('改错了');
    expect((await history('knowledge', KNOWN)).versions.map((v) => v.state)).toEqual(['now', 'pending']);
    expect(await publish()).toMatchObject({ status: 200, body: { version: 1 } });
    const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, ...rest } = before;
    expect(await contentOf(KNOWN)).toEqual({ ...rest, reviewed_by: null });
    expect((await list()).rows[0]).toMatchObject({ action: '恢复', version: 1, changed: '适用条件' });
    expect((await list()).rows[0]!.by).toBeTruthy();
    await auditTables(place());
  });
  it('删掉的可以恢复；撤回的不改动', async () => {
    const before = await contentOf(STRUCTURE);
    await drop('knowledge', STRUCTURE);
    await restore('knowledge', STRUCTURE);
    const [pending] = (await ok<Api['changes']>('GET', 'changes')).changes;
    expect(pending).toMatchObject({ kind: 'restore', target: STRUCTURE, title: before.statement });
    await ok('DELETE', `changes/${pending!.id}`);
    expect(await contentOf(STRUCTURE)).toBeUndefined();
    await restore('knowledge', STRUCTURE);
    expect((await publish()).status).toBe(200);
    expect((await contentOf(STRUCTURE)).conditions).toBe(before.conditions);
  });
  it('专利只恢复处理结果：法律状态和公开文本保留现在的，不会因此变成白灯', async () => {
    const [feature, { rights }] = [(await contentOf(PATENT, 'patent')).independent_claims[0].elements[0].feature, await contentOf(PATENT, 'patent')];
    // 以前查得失效，后来改正为没有查册
    await change('patent', PATENT, (p) => { p.rights = p.rights.map((r: any) => ({ ...r, official_register_verified: true, status_light: 'WHITE', checked_by: '甲', checked_on: '2026-12-01', register_name: '登记簿', query_ref: '1' })); });
    await change('patent', PATENT, (p) => { p.rights = rights; });
    await change('patent', PATENT, (p) => { p.independent_claims[0].elements[0].feature = '拆错了'; });
    const { versions } = await history('patent', PATENT);
    expect(versions.map((v) => v.preview.map((d) => d.label))).toEqual([[], ['权利要求 1 技术特征 US-C1-F1'], ['权利要求 1 技术特征 US-C1-F1'], ['权利要求 1 技术特征 US-C1-F1']]);
    // 白灯那一版
    expect((await restore('patent', PATENT, 2)).status).toBe(200);
    expect((await publish()).status).toBe(200);
    const now = await contentOf(PATENT, 'patent');
    expect([now.independent_claims[0].elements[0].feature, now.rights, now.reviewed_by]).toEqual([feature, rights, undefined]);
    await auditTables(place());
  });
  it('依据的原文不同的不能恢复，写明原因', async () => {
    await change('patent', PATENT, (p) => { p.scope_vs_us = '相同'; });
    await db.update(schema.libraryHistory).set({ content: sql`jsonb_set(${schema.libraryHistory.content}::jsonb, '{publication}', '"US1A"')::json` }).where(eq(schema.libraryHistory.kind, 'text'));
    expect((await history('patent', PATENT)).versions[1]).toMatchObject({ state: null, reason: expect.stringContaining('原文与现在的不同') });
    expect(await restore('patent', PATENT)).toMatchObject({ status: 400, body: { message: expect.stringContaining('原文与现在的不同') } });
  });
  it('采集记录恢复后按未核对算，不会凭旧的核对变成已覆盖', async () => {
    const row = [...(await loadLibrary(place())).records.values()].find((r) => r.kind === 'coverage' && (r.content as any).official_check_result === '一致')!;
    await change('coverage', row.id, (c) => { c.query = '换了检索式'; });
    expect((await restore('coverage', row.id)).status).toBe(200);
    expect((await publish()).status).toBe(200);
    expect(await contentOf(row.id, 'coverage')).toMatchObject({ query: (row.content as any).query, official_check_result: null, checked_by: null });
  });
  it('看过以后又改了的、列入以后又改了的、恢复后不合格的，都不恢复', async () => {
    await change('knowledge', KNOWN, (k) => { k.conditions = '第一次'; });
    const seen = await history('knowledge', KNOWN);
    await change('knowledge', KNOWN, (k) => { k.conditions = '第二次'; });
    expect((await call('POST', `history/${seen.versions[1]!.id}/restore`, { basis: seen.basis })).body.message).toContain('刚刚又有改动');
    expect((await restore('knowledge', KNOWN)).status).toBe(200);
    await change('knowledge', KNOWN, (k) => { k.conditions = '第三次'; });
    expect((await publish()).body.message).toMatch(/没有发布[^]*恢复“[^]*列入以后/);
    expect((await contentOf(KNOWN)).conditions).toBe('第三次');
    // 那一版引用的出处后来没有了
    await db.update(schema.libraryHistory).set({ content: sql`jsonb_set(${schema.libraryHistory.content}::jsonb, '{sources}', '["NONE#1"]')::json` }).where(sql`${schema.libraryHistory.recordId} = ${KNOWN} and ${schema.libraryHistory.revision} = 1`);
    expect(await restore('knowledge', KNOWN)).toMatchObject({ status: 400, body: { message: expect.stringContaining('没有保存') } });
    expect((await call('POST', 'history/999999/restore', { basis: seen.basis })).status).toBe(404);
  });
  it('同一条另有待发布的更正时不存；品类和用语不在这里恢复', async () => {
    await change('knowledge', KNOWN, (k) => { k.conditions = '改过'; });
    await db.insert(collectionSchema.recordChanges).values({ kind: 'correction', target: KNOWN, title: 'x', payload: { hash: 'x', reports: [] }, baseHash: 'x', proposedBy: '甲', proposedOn: '2026-12-28' });
    expect((await restore('knowledge', KNOWN)).body.message).toContain('另有待发布的改动');
    await change('domain', 'demo-hinge', (d) => { d.name = '换了名'; });
    expect((await history('domain', 'demo-hinge')).versions.map((v) => v.state)).toEqual(['now', null]);
    expect((await restore('domain', 'demo-hinge')).body.message).toContain('品类与部位');
  });
});

describe('记录文件', () => {
  const pack = (files: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))).toString('base64');
  const exported = async (): Promise<Record<string, string>> => {
    const r = await signedIn(app, db, LEAD).inject({ method: 'POST', url: '/api/library/export' });
    expect([r.statusCode, r.headers['content-type']]).toEqual([200, 'application/zip']);
    return Object.fromEntries(Object.entries(unzipSync(r.rawPayload)).map(([k, v]) => [k, strFromU8(v)]));
  };
  /** 改导出的一份 yaml */
  const edited = (files: Record<string, string>, path: string, alter: (content: any) => void) => {
    const content = parse(files[path]!);
    alter(content);
    return { ...files, [path]: stringify(content, { lineWidth: 0 }) };
  };
  const knowledgeFile = (files: Record<string, string>) => Object.keys(files).find((f) => f.includes('/knowledge/') && files[f]!.includes(`record_id: ${KNOWN}\n`))!;
  const compare = (files: Record<string, string>) => ok<Api['compared']>('POST', 'library/compare', { data: pack(files) });
  const good = async (files: Record<string, string>) => {
    const found = await compare(files);
    if (found.errors) throw new Error(JSON.stringify(found.errors));
    return found;
  };
  const conditions = (value: string) => (f: any) => { f.knowledge.find((k: any) => k.record_id === KNOWN).conditions = value; };

  it('导出的再导入，与知识库相同；记下上次是谁导出的', async () => {
    expect(await ok('GET', 'library')).toEqual({ exportedAt: null, exportedBy: null });
    const files = await exported();
    expect(Object.keys(files).every((f) => /^(common|domains)\//.test(f))).toBe(true);
    expect(await good(files)).toMatchObject({ added: [], updated: [], conflicts: [], newer: 0, missing: 0 });
    const { exportedAt, exportedBy } = await ok('GET', 'library');
    expect([Boolean(exportedAt), Boolean(exportedBy)]).toEqual([true, true]);
  });
  it('先列出新增和更新，确认后才写入；专利和原文算一条', async () => {
    let files = await exported();
    files = edited(files, knowledgeFile(files), conditions('文件里改过'));
    files = edited(files, knowledgeFile(files), (f) => { f.knowledge.push({ ...f.knowledge.find((k: any) => k.record_id === KNOWN), record_id: 'DK-DEMO-009', reviewed_by: null, reviewed_on: undefined, reviewed_hash: undefined }); });
    files = edited(files, US, (p) => { p.scope_vs_us = '相同'; });
    const found = await good(files);
    expect([found.added.map((r) => r.recordId), found.updated.map((r) => [r.kind, r.recordId, r.differences.map((d) => d.label)]).sort()]).toEqual([['DK-DEMO-009'], [['knowledge', KNOWN, ['适用条件']], ['patent', PATENT, ['与美国版相比']]]]);
    expect((await contentOf(KNOWN)).conditions).not.toBe('文件里改过');
    expect(await ok('POST', 'library/import', { data: pack(files), checksum: found.checksum, choices: {} })).toEqual({ imported: 3 });
    expect((await contentOf(KNOWN)).conditions).toBe('文件里改过');
    expect((await list()).rows.map((r) => r.action)).toEqual(['导入', '导入', '导入']);
    await auditTables(place());
  });
  it('两边都改过的列为冲突，逐条选；没有选完不导入，选保留的不动', async () => {
    const other = 'DK-DEMO-002';
    let files = await exported();
    files = edited(files, knowledgeFile(files), conditions('文件里改过'));
    const path = Object.keys(files).find((f) => f.includes('/knowledge/') && files[f]!.includes(`record_id: ${other}\n`))!;
    files = edited(files, path, (f) => { f.knowledge.find((k: any) => k.record_id === other).conditions = '文件里也改过'; });
    await change('knowledge', KNOWN, (k) => { k.conditions = '门户上改过'; });
    await change('knowledge', other, (k) => { k.conditions = '门户上也改过'; });
    const { checksum, conflicts, updated } = await good(files);
    expect([updated, conflicts.map((c) => c.key).sort(), conflicts.find((c) => c.recordId === KNOWN)!.differences]).toEqual([[], [`knowledge/${KNOWN}`, `knowledge/${other}`], [{ label: '适用条件', before: '门户上改过', after: '文件里改过' }]]);
    const send = (choices: object, sum = checksum) => call('POST', 'library/import', { data: pack(files), checksum: sum, choices });
    expect((await send({ [`knowledge/${KNOWN}`]: 'file' })).body.message).toContain('还有冲突没有选');
    expect((await send({ [`knowledge/${KNOWN}`]: 'library', [`knowledge/${other}`]: 'library' })).body.message).toContain('没有要导入的内容');
    expect((await send({ [`knowledge/${KNOWN}`]: 'file', [`knowledge/${other}`]: 'library' })).body).toEqual({ imported: 1 });
    expect([(await contentOf(KNOWN)).conditions, (await contentOf(other)).conditions]).toEqual(['文件里改过', '门户上也改过']);
  });
  it('比较以后知识库又有改动的，不导入', async () => {
    let files = await exported();
    files = edited(files, knowledgeFile(files), conditions('文件里改过'));
    const { checksum } = await good(files);
    await change('knowledge', KNOWN, (k) => { k.conditions = '门户上改过'; });
    expect((await call('POST', 'library/import', { data: pack(files), checksum, choices: {} })).body.message).toContain('又有改动，没有导入');
    expect((await contentOf(KNOWN)).conditions).toBe('门户上改过');
  });
  it('故意写错的，指出文件和错在哪里，不能导入', async () => {
    const files = await exported();
    expect((await compare(edited(files, US, (p) => { p.total_claims_count = 99; }))).errors).toEqual([{ where: US, message: expect.stringContaining('99') }]);
    expect((await compare({ ...files, [US]: 'a: [' })).errors!.map((e) => e.where)).toContain(US);
    expect((await compare({ ...files, [`${DOMAIN}/records/多出来.yaml`]: 'a: 1' })).errors).toHaveLength(1);
    const refused = async (data: string) => (await call('POST', 'library/compare', { data })).body.message as string;
    expect(await refused(Buffer.from('不是压缩包').toString('base64'))).toContain('打不开');
    expect(await refused(pack({ 'a.txt': 'x' }))).toContain('没有记录文件');
    expect(await refused(pack({ ...files, 'readme.txt': 'x' }))).toContain('readme.txt 不是记录文件');
    expect(await refused(pack({ ...files, 'domains/../../x.yaml': 'x' }))).toContain('路径不正确');
    expect(await refused('')).toContain('请选择文件');
  });
  it('重新压缩时多套了一层文件夹、带着系统的隐藏文件，照样能读', async () => {
    const files = { [`记录/${BASICS}`]: 'x', '记录/common/structure_terms.yaml': 'y', '__MACOSX/记录/._common': 'z', '记录/.DS_Store': 'z' };
    expect([...unpack(Buffer.from(pack(files), 'base64')).keys()]).toEqual([BASICS, 'common/structure_terms.yaml']);
  });
});
