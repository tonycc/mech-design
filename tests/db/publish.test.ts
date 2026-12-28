import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Api, buildApp, collectionSchema as c, connect, type Db, getWikiPage, hasPgroonga, listChanges, migrateAll, schema, setKnowledgeEnabled, withdrawChange, getTodo } from '@mech-design/server';
import type { Role } from '@mech-design/shared';
import { approveKnowledge, auditTables, correctKnowledge, type JobOptions, knowledgeHash, type Library, loadLibrary, publishChanges, registerCheck, registerCoverage, replaceLibrary, resolveTerm, reviewer, runNext, setKnowledge, withdraw, withRecords, writeRecords } from '@mech-design/wiki-compiler';
import { Copy, DOMAIN, FAMILY, REPO, whileFailing, wikiBody } from '../library.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const search = await hasPgroonga(admin.db);
const names: string[] = [];
const TODAY = '2026-12-25';
const BASICS = `${DOMAIN}/records/knowledge/basics.yaml`;
const STRUCTURES = `${DOMAIN}/records/knowledge/structures.yaml`;
const SCHEMA = `${DOMAIN}/domain_schema.yaml`;
const TERMS = 'common/structure_terms.yaml';
const US = `${FAMILY}/US90000001.yaml`;
const [BASELINE, FAILURE, STRUCTURE] = ['DK-DEMO-001', 'DK-DEMO-002', 'ST-DEMO-001'];
const [OLD, NEW] = ['销轴磨损后页板下垂', '销轴磨损后，页板会下垂'];
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let app: ReturnType<typeof buildApp>;

async function newDatabase(collection: boolean) {
  const name = `mech_test_${randomBytes(4).toString('hex')}`;
  names.push(name);
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  const opened = connect(url.href);
  await migrateAll(opened.db, { withoutSearch: !search, collection });
  return opened;
}
beforeAll(async () => { ({ db, close } = await newDatabase(true)); });
afterAll(async () => {
  await close?.();
  for (const name of names) await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

const text = (file = BASICS) => readFileSync(copy.path(file), 'utf8');
const PAGES = ['slot/demo-hinge/pin_joint', 'source/FAM-DEMO'];
/** 数据库里的几份记录 */
const files = () => [BASICS, STRUCTURES, SCHEMA, TERMS, US].map(text);
/** 改一处记录 */
const swap = (file: string, from: string, to: string) => {
  expect(text(file).split(from).length).toBe(2);
  copy.write(file, text(file).replace(from, to));
};
const TIP = '  - {id: conical_pin_tip, kind: "零件", name: "圆锥销尖", key: true, candidate: true}\n';
const CAP = '  - {id: pin_cap, kind: "零件", name: "销帽", key: true, candidate: true}\n';
const start = () => {
  const { root } = copy;
  return buildApp({
    db, collection: true, today: () => TODAY, reviewer: reviewer({ db, root, runsJobs: true }),
    resolveTerm: (id, decision, handler) => resolveTerm({ db, root }, id, decision, handler),
    correctKnowledge: (id, input, handler) => correctKnowledge({ db, root }, id, input, handler),
    publisher: { approve: (id, input, handler) => approveKnowledge({ db, root }, id, input, handler), publish: (checksum, handler) => publishChanges({ db, root }, checksum, handler), withdraw: (id) => withdraw({ db, root }, id), registerCoverage: (input, handler) => registerCoverage({ db, root }, input, handler), registerCheck: (docId, input, handler) => registerCheck({ db, root }, docId, input, handler) },
  });
};
beforeEach(async () => {
  await db.execute(sql`truncate records_commits, record_changes, releases, ingest_jobs, job_logs, review_items, error_reports, domain_overrides, customer_register_checks restart identity cascade`);
  copy = new Copy(db);
  swap(SCHEMA, 'symptom_tags:\n', `${TIP}${CAP}symptom_tags:\n`);
  swap(US, '[pin_joins_leaves, tapered_pin_end]', '[pin_joins_leaves, conical_pin_tip, pin_cap]');
  await copy.save();
  app = start();
});
afterEach(async () => {
  await app.close();
  copy.dispose();
});

const call = async (role: Role, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload: object = {}) => {
  const r = await signedIn(app, db, role).inject({ method, url: `/api/${path}`, ...(method === 'GET' ? {} : { payload }) });
  return { status: r.statusCode, body: r.json() };
};
const LEAD = 'platform_lead';
const RD = 'rd_lead';
const get = async <K extends keyof Api>(_kind: K, path: string, role: Role = LEAD): Promise<Api[K]> => {
  const { status, body } = await call(role, 'GET', path);
  expect([status, body.message]).toEqual([200, undefined]);
  return body;
};
const ok = async (sent: ReturnType<typeof call>) => {
  const { status, body } = await sent;
  expect([status, body.message]).toEqual([200, undefined]);
  return body;
};
const list = () => get('changes', 'changes');
const publish = async (checksum?: string) => call(LEAD, 'POST', 'changes/publish', { checksum: checksum ?? (await list()).checksum });
const known = async (id: string) => (await db.select().from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, id)))[0]!;
const reports = () => db.select().from(schema.errorReports).orderBy(schema.errorReports.id);
/** 报告一处错误并更正 */
async function correct(target = FAILURE, change: object = { statement: NEW }) {
  await ok(call('engineer', 'POST', 'reports', { targetId: target, description: '示例' }));
  const report = (await get('reportsToHandle', 'reports/handling')).reports[0]!;
  const { statement, conditions, contentHash } = (report.target!.pending ?? report.target!.knowledge)!;
  return { id: report.id, ...(await call(LEAD, 'PUT', `reports/${report.id}/correction`, { statement, conditions, contentHash, note: '已核实', ...change })) };
}
/** 按审定人现在看到的内容审定 */
async function approve(target = FAILURE, input: object = target === FAILURE ? { severity: '高' } : {}, role: Role = RD) {
  const { body } = await call(RD, 'GET', `approvals/${target}`);
  const version = body.version ?? (await known(target)).contentHash;
  return call(role, 'PUT', `knowledge/${target}/approval`, { version, ...input });
}
const merge = (id = 'conical_pin_tip', into: string | null = 'tapered_pin_end') => call(LEAD, 'PUT', `terms/${id}`, { into, sameScope: into !== null });
const shownTerms = async () => (await get('patent', 'patents/US90000001')).claims.flatMap((x) => x.elements ?? []).flatMap((e) => e.terms);
/** 门户上看得到的知识 */
const portal = async () => [await db.select().from(schema.designKnowledge).orderBy(schema.designKnowledge.recordId), await db.select().from(schema.domainVocabularies).orderBy(schema.domainVocabularies.domainId), await shownTerms(), await Promise.all(PAGES.map((slug) => wikiBody(db, slug)))];
/** 发布不成：记录、门户、改动、报错和版本都不变 */
async function refusedToPublish(message: string | RegExp, run = publish) {
  await copy.save();
  const state = async () => [files(), await portal(), await list(), await reports(), await db.select().from(c.releases)];
  const before = await state();
  const { status, body } = await run();
  expect([status, body.message]).toEqual([400, expect.stringMatching(message)]);
  expect(await state()).toEqual(before);
  return body.message as string;
}

it('任务自动发布和重新导入时，待发布的改动不生效，也不丢', async () => {
  await ok(correct());
  await ok(approve());
  await ok(merge());
  const [before, waiting, saved] = [await portal(), await list(), files()];
  expect(waiting.changes.map((x) => x.kind)).toEqual(['correction', 'approval', 'term']);
  await db.insert(c.ingestJobs).values({ kind: 'retry', request: 'FAM-DEMO', familyId: 'FAM-DEMO', state: 'queued', step: 'publish', runs: 1 });
  const onPublish = vi.fn();
  const options: JobOptions = { db, root: copy.root, tools: { sleep: async () => {} }, split: { secret: undefined }, onPublish };
  expect((await runNext(options))!.job.kind).toBe('retry');
  expect(onPublish).toHaveBeenCalled();
  expect([await portal(), await list()]).toEqual([before, waiting]);
  await copy.save();
  expect([await portal(), await list()]).toEqual([before, waiting]);
  expect(files().slice(0, 4)).toEqual(saved.slice(0, 4));
  expect(await publish()).toEqual({ status: 200, body: { version: 1 } });
});

it('三种改动一起发布，同时生效，版本加一；账号、报错、查册和停用都还在', async () => {
  await ok(call(RD, 'POST', 'patents/US90000001/customer-checks/US', { statusLight: 'WHITE', registerName: '示例登记簿', queryRef: '1', checkedBy: '示例', checkedOn: '2026-12-01', publications: (await get('patent', 'patents/US90000001')).patent.publications }));
  await setKnowledgeEnabled(db, BASELINE, false, { by: '示例', on: TODAY });
  await ok(correct());
  await ok(approve());
  await ok(approve(STRUCTURE));
  await ok(merge());
  await ok(merge('pin_cap', null));
  const before = await portal();
  const kept = async () => [await db.select().from(schema.users), await db.select().from(schema.customerRegisterChecks), await db.select().from(schema.domainOverrides), (await reports()).map(({ status: _, ...r }) => r)];
  const customer = await kept();
  expect(customer.map((rows) => rows.length > 0)).toEqual([true, true, true, true]);
  // 发布前：门户不变，仍是未审定；处理过的不再列为待处理
  expect(await known(FAILURE)).toMatchObject({ statement: OLD, severity: null, reviewedBy: null });
  expect((await get('terms', 'terms')).candidates).toEqual([]);
  const todo = await get('todo', 'todo');
  expect([todo.terms, todo.reports, todo.changes.length]).toEqual([[], [], 5]);
  expect((await get('reports', 'reports', 'engineer'))[0]!.status).toBe('corrected_pending');
  expect(await list()).toMatchObject({ version: 0, changes: [
    { kind: 'correction', target: FAILURE, title: OLD, payload: { statement: NEW }, by: '测试账号', on: TODAY },
    { kind: 'approval', target: FAILURE, title: NEW, payload: { severity: '高' } }, { kind: 'approval', target: STRUCTURE, payload: {} },
    { kind: 'term', title: '圆锥销尖', payload: { into: { id: 'tapered_pin_end', name: '带锥度的销轴端部' } } }, { kind: 'term', title: '销帽', payload: { into: null } },
  ] });
  expect(await publish()).toEqual({ status: 200, body: { version: 1 } });
  expect(await portal()).not.toEqual(before);
  expect(await known(FAILURE)).toMatchObject({ statement: NEW, severity: '高', reviewedBy: '测试账号', reviewedOn: TODAY });
  expect(await known(STRUCTURE)).toMatchObject({ reviewedBy: '测试账号', reviewedOn: TODAY });
  const library = copy.library();
  const { record } = library.knowledge.find((k) => k.record.record_id === FAILURE)!;
  expect(record.reviewed_hash).toBe(knowledgeHash(library, record));
  expect(await shownTerms()).toEqual(expect.arrayContaining(['带锥度的销轴端部', '销帽']));
  expect((await reports())[0]!.status).toBe('corrected');
  expect(await kept()).toEqual(customer);
  expect(await list()).toMatchObject({ version: 1, changes: [] });
  // 版本记录：谁在何时发布了哪些改动
  expect(await db.select().from(c.releases)).toEqual([{ version: 1, publishedBy: '测试账号', publishedAt: expect.any(Date) }]);
  expect(await db.$count(c.recordChanges, eq(c.recordChanges.version, 1))).toBe(5);
  expect((await publish()).body.message).toContain('没有待发布的改动');
  await ok(correct(FAILURE, { statement: '又改了一次' }));
  expect((await publish()).body).toEqual({ version: 2 });
  // 更正后以前的审定不再算数
  expect(await known(FAILURE)).toMatchObject({ statement: '又改了一次', reviewedBy: null });
});

describe('有一项不行就全部不发布，并指明是哪一项；撤回后其余的能发布', () => {
  it('更正所依据的内容变了', async () => {
    await ok(correct());
    await ok(approve());
    await ok(merge());
    swap(BASICS, OLD, '别人改的');
    const message = await refusedToPublish(`更正“${OLD}”（${FAILURE}）：更正以后，记录里的内容又变了`);
    expect(message).not.toMatch(/圆锥销尖|审定/);
    await ok(call(LEAD, 'DELETE', `changes/${(await list()).changes[0]!.id}`));
    expect((await publish()).status).toBe(200);
    expect([(await known(FAILURE)).statement, (await reports())[0]!.status]).toEqual(['别人改的', 'open']);
  });
  it('审定以后内容变了', async () => {
    await ok(approve(BASELINE));
    swap(BASICS, 'value: 0.05', 'value: 0.08');
    await refusedToPublish(`审定“销轴与孔的间隙”（${BASELINE}）：审定以后内容已经变了`);
  });
  it('设计知识已经移除', async () => {
    await ok(correct(BASELINE, { conditions: '新条件' }));
    copy.edit(BASICS, (d) => { d.knowledge.shift(); }).edit(STRUCTURES, (d) => { for (const s of d.knowledge) s.related_records = s.related_records.filter((r: string) => r !== BASELINE); });
    await refusedToPublish(`${BASELINE} 已经移除`);
  });
  it('候选用语随重新拆解删去、定义改过，或又有新的疑问', async () => {
    await ok(merge('pin_cap', null));
    await ok(merge());
    const original = files();
    swap(SCHEMA, TIP, '');
    swap(US, 'conical_pin_tip, ', '');
    await refusedToPublish(/用语“圆锥销尖”（conical_pin_tip）：候选用语已经不在/);
    copy.write(SCHEMA, original[2]!).write(US, original[4]!);
    swap(SCHEMA, 'name: "圆锥销尖"', 'name: "圆锥形销尖"');
    await refusedToPublish('用语的定义又变了');
    copy.write(SCHEMA, original[2]!);
    swap(US, '[pin_joins_leaves, conical_pin_tip, pin_cap]', '[pin_joins_leaves, conical_pin_tip, pin_cap]\n        term_doubts:\n          - {term: conical_pin_tip, problem: "引文没有限定圆锥"}');
    await refusedToPublish(/又有新的疑问.*引文没有限定圆锥/);
  });
  it('重做后通不过检查的，指明从哪一项起不合格、错在哪里', async () => {
    await ok(merge('pin_cap', null));
    await ok(merge());
    await ok(correct());
    // 前两项合格，最后一项能重做，但结论是空的
    await db.update(c.recordChanges).set({ payload: { statement: '', hash: '000000000000', reports: [1] } }).where(eq(c.recordChanges.kind, 'correction'));
    const message = await refusedToPublish(new RegExp(`更正“${OLD}”（${FAILURE}）：改动后有 \\d+ 处不合格：\\n.*failure_mode\\.yaml  ${FAILURE}：`));
    expect(message).not.toContain('用语“');
  });
  it('现有记录本来就不合格', async () => {
    await ok(correct());
    swap(US, 'total_claims_count: 5', 'total_claims_count: 4');
    await refusedToPublish(/现有记录有 1 处不合格[^]*US90000001\.yaml {2}权利要求总数应为 5/);
  });
});

it('本公司查册“登记后有新的公开文本”与发布更新互不影响：客户表逐行不变，仍须重新核对', async () => {
  await ok(call(RD, 'POST', 'patents/US90000001/customer-checks/US', { statusLight: 'WHITE', registerName: '示例登记簿', queryRef: '1', checkedBy: '示例', checkedOn: '2026-12-01', publications: (await get('patent', 'patents/US90000001')).patent.publications }));
  copy.edit(US, (d) => { d.publications.push('US9000001A1'); });
  await copy.save();
  const customer = async () => [await db.select().from(schema.customerRegisterChecks), await get('unsettledChecks', 'customer-checks/unsettled', RD), (await get('patent', 'patents/US90000001', RD)).rights.map((r) => [r.country, r.light, r.reason])];
  const before = await customer();
  expect(before[1]).toMatchObject([{ docId: 'US90000001', problem: 'outdated' }]);
  // 合并用语会改写同一件专利的记录
  await ok(merge());
  await ok(correct());
  expect(await customer()).toEqual(before);
  expect((await publish()).status).toBe(200);
  expect(await shownTerms()).toContain('带锥度的销轴端部');
  expect(await customer()).toEqual(before);
});

it('两条候选并入同一条用语，先后重做，不算定义变了', async () => {
  await ok(merge());
  await ok(merge('pin_cap'));
  expect((await publish()).status).toBe(200);
  expect(copy.library().vocabularies.get('common')!.terms[0]!.synonyms).toEqual(['锥形销端', '圆锥销尖', '销帽']);
  expect((await shownTerms()).filter((t) => t === '带锥度的销轴端部')).toHaveLength(1);
});

it('确认期间新增或撤回了改动，不发布，提示刷新', async () => {
  await ok(correct());
  const seen = (await list()).checksum;
  await ok(merge());
  await refusedToPublish('刚刚变了', () => publish(seen));
  await ok(call(LEAD, 'DELETE', `changes/${(await list()).changes[1]!.id}`));
  expect((await list()).checksum).toBe(seen);
  await ok(correct(FAILURE, { statement: '再改' }));
  await refusedToPublish('刚刚变了', () => publish(seen));
});
it('写入以前改动被撤回的，也不发布', async () => {
  await ok(correct());
  await ok(merge());
  const { checksum, changes } = await list();
  const before = files();
  const original = db.transaction.bind(db);
  let withdrawn = false;
  let nth = 0;
  const spy = vi.spyOn(db, 'transaction').mockImplementation(async (run, config) => {
    if (!config && ++nth === 1) {
      withdrawn = true;
      await original(async (tx) => { await tx.delete(c.recordChanges).where(eq(c.recordChanges.id, changes[1]!.id)); });
    }
    return original(run, config);
  });
  try {
    await expect(publishChanges({ db, root: copy.root }, checksum, { by: '示例', on: TODAY })).rejects.toThrow('刚刚变了');
  } finally {
    spy.mockRestore();
  }
  expect([withdrawn, files(), (await listChanges(db)).version]).toEqual([true, before, 0]);
});
it('同时发布两次，只成一次', async () => {
  await ok(correct());
  const { checksum } = await list();
  const both = await Promise.all([publish(checksum), publish(checksum)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  expect([(await list()).version, await db.$count(c.releases)]).toEqual([1, 1]);
});

describe('更正与审定的先后', () => {
  it('先更正后审定：审定的是更正后的内容，看着旧内容的不能审定', async () => {
    await ok(correct());
    const old = (await known(FAILURE)).contentHash;
    expect((await get('approvals', 'approvals', RD))[FAILURE]).toEqual({ corrected: true, approval: null });
    expect((await call(RD, 'PUT', `knowledge/${FAILURE}/approval`, { version: old, severity: '高' })).body.message).toContain('内容已经变了');
    await ok(approve());
    expect((await approve()).body.message).toContain('已经审定过');
    expect((await get('approvals', 'approvals', RD))[FAILURE]!.approval).toEqual({ by: '测试账号', on: TODAY });
    expect((await publish()).status).toBe(200);
    expect(await known(FAILURE)).toMatchObject({ statement: NEW, severity: '高', reviewedBy: '测试账号' });
    expect((await approve()).body.message).toContain('已经审定过');
  });
  it('先审定后更正：审定作废，要重新审定', async () => {
    await ok(approve());
    expect((await correct()).body).toEqual({ voided: true });
    expect((await list()).changes.map((x) => x.kind)).toEqual(['correction']);
    expect((await publish()).status).toBe(200);
    expect(await known(FAILURE)).toMatchObject({ statement: NEW, severity: null, reviewedBy: null });
  });
  it('再改即替换：只留一项，两条报错一起发布；审定也作废', async () => {
    await ok(correct());
    await ok(approve());
    expect((await correct(FAILURE, { statement: NEW })).body.message).toContain('都没有改动');
    expect((await correct(FAILURE, { statement: OLD })).body.message).toContain('撤回原来的更正');
    await db.delete(schema.errorReports).where(eq(schema.errorReports.status, 'open'));
    expect((await correct(FAILURE, { conditions: '新条件' })).body).toEqual({ voided: true });
    const { changes } = await list();
    expect(changes).toMatchObject([{ kind: 'correction', title: OLD, payload: { statement: NEW, conditions: '新条件' } }]);
    expect((await publish()).status).toBe(200);
    expect(await known(FAILURE)).toMatchObject({ statement: NEW, conditions: '新条件' });
    expect((await reports()).map((r) => r.status)).toEqual(['corrected', 'corrected']);
  });
  it('撤回更正：报错都恢复待处理，针对它的审定一并撤回；候选用语撤回后重新列出', async () => {
    await ok(correct());
    await ok(correct(FAILURE, { statement: '再改' }));
    await ok(approve());
    await ok(merge());
    const { changes } = await list();
    const before = await portal();
    await ok(call(LEAD, 'DELETE', `changes/${changes.find((x) => x.kind === 'correction')!.id}`));
    expect((await list()).changes.map((x) => x.kind)).toEqual(['term']);
    expect(await reports()).toMatchObject([1, 2].map(() => ({ status: 'open', resolutionNote: null, resolvedBy: null, resolvedOn: null })));
    expect((await get('todo', 'todo')).reports).toHaveLength(2);
    expect((await merge()).body.message).toContain('已经处理过');
    const term = changes.find((x) => x.kind === 'term')!.id;
    await ok(call(LEAD, 'DELETE', `changes/${term}`));
    expect((await call(LEAD, 'DELETE', `changes/${term}`)).status).toBe(404);
    expect((await get('terms', 'terms')).candidates.map((x) => x.id)).toEqual(['conical_pin_tip', 'pin_cap']);
    expect(await portal()).toEqual(before);
  });
  it('再次更正时，原来的更正恰好被撤回的，不存', async () => {
    await ok(correct());
    const { id } = (await list()).changes[0]!;
    await ok(call('engineer', 'POST', 'reports', { targetId: FAILURE, description: '示例' }));
    const report = (await get('reportsToHandle', 'reports/handling')).reports[0]!;
    const original = db.transaction.bind(db);
    let withdrawn = false;
    let nth = 0;
    const spy = vi.spyOn(db, 'transaction').mockImplementation(async (run, config) => {
      if (!config && ++nth === 1) {
        withdrawn = true;
        await withdrawChange(db, id);
      }
      return original(run, config);
    });
    try {
      const input = { statement: NEW, conditions: '新条件', contentHash: report.target!.pending!.contentHash, note: '示例' };
      await expect(correctKnowledge({ db, root: copy.root }, report.id, input, { by: '示例', on: TODAY })).rejects.toThrow('原来的更正刚刚撤回');
    } finally {
      spy.mockRestore();
    }
    expect([(await list()).changes, (await reports()).map((r) => r.status)]).toEqual([[], ['open', 'open']]);
  });
  it('已经发布的不能撤回', async () => {
    await ok(merge());
    const [change] = (await list()).changes;
    await publish();
    expect((await call(LEAD, 'DELETE', `changes/${change!.id}`)).body.message).toContain('已经发布，不能撤回');
  });
});

describe('审定', () => {
  it.each<Role>(['platform_lead', 'engineer'])('%s 不能审定', async (role) => {
    expect((await approve(FAILURE, { severity: '高' }, role)).status).toBe(403);
    expect((await list()).changes).toEqual([]);
  });
  it('失效模式须选严重度，其他的不能填；不用审定的、停用的和不存在的不收', async () => {
    expect((await approve(FAILURE, {})).body.message).toBe('请选择严重度');
    expect((await approve(FAILURE, { severity: '很高' })).body.message).toBe('请选择严重度');
    expect((await approve(BASELINE, { severity: '高' })).body.message).toContain('只有失效模式');
    copy.edit(BASICS, (d) => { d.knowledge.push({ ...d.knowledge[0], record_id: 'DK-DEMO-009', kind: 'mechanism' }); });
    await copy.save();
    expect((await approve('DK-DEMO-009')).body.message).toContain('不用审定');
    await setKnowledgeEnabled(db, FAILURE, false, { by: '示例', on: TODAY });
    expect((await approve()).body.message).toContain('已停用');
    expect((await call(RD, 'PUT', 'knowledge/NONE/approval', { version: '000000000000' })).status).toBe(404);
    expect((await list()).changes).toEqual([]);
  });
});

describe('发布中断', () => {
  /** 发布的事务结束后断开；commits 为 false 时没有提交成 */
  const interrupted = async (commits: boolean, reachable: boolean) => {
    const { checksum } = await list();
    const original = db.transaction.bind(db);
    const select = db.select.bind(db);
    let broken = false;
    const selects = vi.spyOn(db, 'select').mockImplementation(((...args: []) => (broken && !reachable ? { from: () => Promise.reject(new Error('模拟仍连不上')) } : select(...args))) as unknown as typeof db.select);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const spy = vi.spyOn(db, 'transaction').mockImplementation(async (run, config) => {
      if (broken && !reachable) throw new Error('模拟仍连不上');
      if (broken) return original(run, config);
      const result = await original(async (tx) => {
        const value = await run(tx);
        broken = (await tx.$count(c.releases)) > 0;
        if (broken && !commits) throw new Error('模拟提交失败');
        return value;
      }, config);
      if (broken) throw new Error('模拟连接中断');
      return result;
    });
    try {
      return await publishChanges({ db, root: copy.root }, checksum, { by: '示例', on: TODAY }).catch((e: Error) => e.message);
    } finally {
      spy.mockRestore();
      selects.mockRestore();
      log.mockRestore();
    }
  };
  beforeEach(async () => {
    await ok(correct());
    await ok(approve());
    await ok(merge());
    await ok(merge('pin_cap', null));
  });
  it('已经提交、只是没收到确认的，按成功处理', async () => {
    expect(await interrupted(true, true)).toEqual({ version: 1 });
    expect([text().includes(NEW), await list()]).toMatchObject([true, { version: 1, changes: [] }]);
  });
  it('确认没有提交的，什么都不变', async () => {
    const before = files();
    expect(await interrupted(false, true)).toContain('没有发布成功，记录和待发布的改动都没有变');
    expect([files(), (await list()).version, (await list()).changes.length]).toEqual([before, 0, 4]);
  });
  it('不知道有没有提交的，如实说明；没有生效的，可以再发布', async () => {
    const before = files();
    const seen = await portal();
    expect(await interrupted(false, false)).toMatch(/不知道这次发布有没有生效。[^]*以页面显示的为准/);
    expect([files(), await portal(), await list()]).toEqual([before, seen, expect.objectContaining({ version: 0 })]);
    expect(await publish()).toEqual({ status: 200, body: { version: 1 } });
  });
});

describe('发布写入时进程被强行结束', () => {
  const CHILD = `
    import { connect } from '@mech-design/server';
    import { publishChanges } from '@mech-design/wiki-compiler';
    const [root, checksum] = process.argv.slice(1);
    await publishChanges({ db: connect().db, root }, checksum, { by: '示例', on: '${TODAY}' });`;
  let before: string[];
  let seen: Awaited<ReturnType<typeof portal>>;
  beforeEach(async () => {
    const url = Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${names[0]!}` }).href;
    await ok(correct());
    await ok(approve());
    await ok(merge());
    [before, seen] = [files(), await portal()];
    const { checksum } = await list();
    // 只让子进程在写完记录、还没提交时停住
    await db.execute(sql.raw(`create function hold_import() returns trigger language plpgsql as $$ begin
      if current_setting('application_name') = 'doomed' then perform pg_sleep(2); end if; return null; end $$;
      create trigger hold_import before insert on domain_vocabularies execute function hold_import()`));
    const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, copy.root, checksum], { cwd: REPO, env: { ...process.env, DATABASE_URL: url, PGAPPNAME: 'doomed' }, stdio: 'ignore' });
    const ended = new Promise((resolve) => { child.once('exit', (_code, signal) => resolve(signal)); });
    try {
      await vi.waitFor(async () => expect((await db.execute(sql`select 1 from pg_stat_activity where application_name = 'doomed' and query like 'insert into "domain_vocabularies"%'`)).rowCount).toBe(1), { timeout: 15_000, interval: 20 });
    } finally {
      child.kill('SIGKILL');
    }
    expect(await ended).toBe('SIGKILL');
    await copy.pull();
    expect([files(), await portal(), (await list()).version, (await list()).changes.length, await db.$count(c.releases)]).toEqual([before, seen, 0, 3, 0]);
  }, 30_000);
  afterEach(async () => { await db.execute(sql.raw('drop trigger hold_import on domain_vocabularies; drop function hold_import()')); });

  it('逐项撤回后，撤回的审定和更正以后也不会带出', async () => {
    for (const { id, kind } of (await list()).changes) {
      // 审定随更正一起撤回
      if (kind !== 'approval') await vi.waitFor(() => ok(call(LEAD, 'DELETE', `changes/${id}`)), { timeout: 10_000 });
    }
    expect([files(), await portal(), (await list()).changes, (await reports())[0]!.status]).toEqual([before, seen, [], 'open']);
    // 重新更正成同样的内容，仍须重新审定
    await ok(correct());
    expect((await publish()).body).toEqual({ version: 1 });
    expect(await known(FAILURE)).toMatchObject({ statement: NEW, severity: null, reviewedBy: null });
  });
  it('再次发布：只成为一个版本，内容完整', async () => {
    await vi.waitFor(async () => expect(await publish()).toEqual({ status: 200, body: { version: 1 } }), { timeout: 10_000 });
    expect(await known(FAILURE)).toMatchObject({ statement: NEW, severity: '高', reviewedBy: '测试账号' });
    expect([await db.$count(c.releases), (await list()).changes, (await reports())[0]!.status]).toEqual([1, [], 'corrected']);
  });
});

it('改动记录都占着抓取锁：抓取锁只在一处取得', () => {
  const sources = ['packages/wiki-compiler/src', 'scripts'].flatMap((dir) => readdirSync(join(REPO, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)));
  expect(sources.filter((f) => readFileSync(join(REPO, f), 'utf8').includes('withFetchLock'))).toEqual(['packages/wiki-compiler/src/commit-records.ts']);
});

describe('审定时看到的就是提交的', () => {
  const shown = (id = FAILURE) => call(RD, 'GET', `approvals/${id}`);
  it('给出整条内容和它的校验值，已套用待发布的更正', async () => {
    expect((await shown()).body).toMatchObject({ statement: OLD, corrected: false, version: (await known(FAILURE)).contentHash });
    await ok(correct());
    const { body } = await shown();
    expect(body).toMatchObject({ statement: NEW, corrected: true, requiredMeasure: expect.any(String), links: [{ label: expect.stringContaining('权利要求') }] });
    // 看过以后又更正的，用看到的那一份审定不了
    await ok(correct(FAILURE, { conditions: '新条件' }));
    expect((await call(RD, 'PUT', `knowledge/${FAILURE}/approval`, { version: body.version, severity: '高' })).body.message).toContain('内容已经变了');
    expect((await list()).changes).toHaveLength(1);
    const again = (await shown()).body;
    expect(again).toMatchObject({ statement: NEW, conditions: '新条件' });
    await ok(call(RD, 'PUT', `knowledge/${FAILURE}/approval`, { version: again.version, severity: '高' }));
    // 发布后的内容就是审定时看到的
    await publish();
    expect(await known(FAILURE)).toMatchObject({ statement: again.statement, conditions: again.conditions, reviewedBy: '测试账号' });
  });
  it('结构方案写明含有哪些用语；不用审定的和不存在的没有；更正所依据的内容变了的，请人重做', async () => {
    expect((await shown(STRUCTURE)).body).toMatchObject({ structure: expect.arrayContaining([expect.objectContaining({ presence: 'yes', name: expect.any(String) })]), related: expect.any(Array) });
    expect((await shown('NONE')).status).toBe(404);
    await ok(correct());
    swap(BASICS, OLD, '别人改的');
    await copy.save();
    expect((await shown()).body.message).toContain('撤回原来的更正');
  });
});
it('更正以后记录又变了的，再次更正不会悄悄覆盖，须先撤回', async () => {
  await ok(correct());
  copy.edit(BASICS, (d) => { d.knowledge[1].conditions = '别人改的条件'; });
  await copy.save();
  const waiting = (await list()).changes;
  expect((await correct(FAILURE, { statement: '再改' })).body.message).toContain('撤回原来的更正，再重新更正');
  expect((await list()).changes).toEqual(waiting);
  await ok(call(LEAD, 'DELETE', `changes/${waiting[0]!.id}`));
  await ok(correct(FAILURE, { statement: '再改' }));
  expect((await publish()).status).toBe(200);
  expect(await known(FAILURE)).toMatchObject({ statement: '再改', conditions: '别人改的条件' });
});

it('标为已核对仍立即生效，不影响待发布的更正', async () => {
  copy.edit(BASICS, (d) => { Object.assign(d.knowledge[0], { kind: 'tolerance' }); });
  await copy.save();
  await ok(correct(BASELINE, { conditions: '新条件' }));
  await ok(call(LEAD, 'PUT', `knowledge/${BASELINE}/review`, { version: (await known(BASELINE)).contentHash }));
  expect((await known(BASELINE)).reviewedBy).toBe('测试账号');
  expect((await publish()).status).toBe(200);
  expect(await known(BASELINE)).toMatchObject({ conditions: '新条件', reviewedBy: null });
});

describe('Wiki 页面', () => {
  const [SLOT, SOURCE] = PAGES as [string, string];
  it('随记录在同一次写入里更新，不用另外生成', async () => {
    await ok(correct());
    await ok(merge());
    expect(await wikiBody(db, SLOT)).toContain(OLD);
    expect((await publish()).body).toEqual({ version: 1 });
    const body = await wikiBody(db, SLOT);
    expect([body.includes(NEW), body.includes(OLD), body.includes('圆锥销尖')]).toEqual([true, false, false]);
    expect(await wikiBody(db, SOURCE)).toContain('带锥度的销轴端部');
  });
  it('按品类、类型和编号读取页面', async () => {
    expect(await getWikiPage(db, { domain: 'demo-hinge', kind: 'slot', id: 'pin_joint' })).toMatchObject({ title: '销轴连接', body: await wikiBody(db, SLOT), citations: expect.arrayContaining([{ record: FAILURE, hash: expect.any(String) }]) });
    expect(await getWikiPage(db, { domain: 'demo-hinge', kind: 'status', id: 'demo-hinge' })).toMatchObject({ body: expect.stringContaining('法律状态') });
    expect(await getWikiPage(db, { domain: 'demo-hinge', kind: 'source', id: 'NONE' })).toBeNull();
  });
  it('本公司查册和本地停用不写进页面', async () => {
    const bodies = async () => new Map((await db.select().from(schema.wikiPages)).map((p) => [p.slug, p.body]));
    const before = await bodies();
    await ok(call(RD, 'POST', 'patents/US90000001/customer-checks/US', { statusLight: 'WHITE', registerName: '客户登记簿', queryRef: '1', checkedBy: '示例', checkedOn: '2026-12-01', publications: (await get('patent', 'patents/US90000001')).patent.publications }));
    await setKnowledgeEnabled(db, FAILURE, false, { by: '示例', on: TODAY });
    await copy.save();
    expect(await bodies()).toEqual(before);
    expect([...before.values()].join()).not.toContain('客户登记簿');
  });
});

describe('写入记录', () => {
  const said = (library: Library, statement: string) => {
    const { packageId, record } = library.knowledge.find((k) => k.record.record_id === FAILURE)!;
    return setKnowledge(library, packageId, { ...record, statement });
  };
  const write = async (alive: () => void, statement = NEW) => {
    const place = { db, root: copy.root, alive };
    const library = await loadLibrary(place);
    await writeRecords(place, library, said(library, statement), { action: '示例' });
  };
  /** 写入期间断开占着抓取锁的连接 */
  const cutting = async (when: 'before' | 'commit', run: () => Promise<void>) => {
    await db.execute(sql.raw(`create function on_write() returns trigger language plpgsql as $$ begin
      perform pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted and pid <> pg_backend_pid() and database = (select oid from pg_database where datname = current_database());
      perform pg_sleep(0.5); return new; end $$;
      create ${when === 'commit' ? 'constraint trigger on_write after' : 'trigger on_write before'} insert or update on library_state ${when === 'commit' ? 'deferrable initially deferred' : ''} for each row execute function on_write()`));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run();
    } finally {
      log.mockRestore();
      await db.execute(sql.raw('drop trigger if exists on_write on library_state; drop function if exists on_write()'));
    }
  };
  it('其间有别的改动：不写，那处改动保留', async () => {
    await withRecords(db, async (alive) => {
      const place = { db, root: copy.root, alive };
      const library = await loadLibrary(place);
      copy.edit(BASICS, (d) => { d.knowledge[0].conditions = '别人改的'; });
      await expect(writeRecords(place, library, said(library, NEW), { action: '示例' })).rejects.toThrow('其间记录有别的改动，请重试');
    });
    expect([(await known(BASELINE)).conditions, (await known(FAILURE)).statement]).toEqual(['别人改的', OLD]);
  });
  it('提交以前抓取锁断开：不写，也不当作成功', async () => {
    const before = await portal();
    await cutting('before', async () => { await expect(withRecords(db, write)).rejects.toThrow('数据库连接断开，操作已中止'); });
    expect(await portal()).toEqual(before);
  });
  it('提交时抓取锁断开：已经生效的按成功处理', async () => {
    await cutting('commit', () => withRecords(db, write));
    await auditTables({ db, root: copy.root });
    expect((await known(FAILURE)).statement).toBe(NEW);
  });
  it('故意写错的记录不能保存', async () => {
    const before = await portal();
    await expect(withRecords(db, (alive) => write(alive, ''))).rejects.toThrow('记录没有改动');
    expect(await portal()).toEqual(before);
  });
  it('没有写成的一次不影响接着写', async () => {
    await withRecords(db, async (alive) => {
      await whileFailing(db, (n) => n === 1, async () => {
        await expect(write(alive)).rejects.toThrow('没有写入成功，记录没有改动');
        expect((await known(FAILURE)).statement).toBe(OLD);
        await write(alive);
      });
    });
    expect((await known(FAILURE)).statement).toBe(NEW);
  });
});

it('没有采集用的表时，查看、报告、回复和停用照常；没有审定和发布', async () => {
  const customer = await newDatabase(false);
  const portal = buildApp({ db: customer.db, today: () => TODAY, publisher: { approve: () => Promise.reject(new Error('不应调用')), publish: () => Promise.reject(new Error('不应调用')), withdraw: () => Promise.reject(new Error('不应调用')), registerCoverage: () => Promise.reject(new Error('不应调用')), registerCheck: () => Promise.reject(new Error('不应调用'))} });
  try {
    await replaceLibrary(customer.db, copy.library());
    const ask = async (role: Role, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => (await signedIn(portal, customer.db, role).inject({ method, url: `/api/${path}`, ...(payload ? { payload } : {}) })).statusCode;
    expect(await ask('engineer', 'POST', 'reports', { targetId: FAILURE, description: '示例' })).toBe(200);
    const slot = 'domain=demo-hinge&slot=pin_joint&countries=US';
    for (const role of ['engineer', RD, LEAD] as const) {
      for (const path of ['catalog', 'knowledge', 'reports', `slot?${slot}`, `structures/${STRUCTURE}?countries=US`, `patents?${slot}`, 'patents/US90000001', 'status', `failures?q=${encodeURIComponent('下垂')}`]) expect([path, await ask(role, 'GET', path)]).toEqual([path, 200]);
    }
    expect(await ask(LEAD, 'GET', 'reports/handling')).toBe(200);
    expect(await ask(LEAD, 'PUT', 'reports/1', { result: 'transferred', note: '示例' })).toBe(200);
    expect(await ask(RD, 'PUT', `knowledge/${FAILURE}/state`, { enabled: false })).toBe(200);
    expect(await getWikiPage(customer.db, { domain: 'demo-hinge', kind: 'slot', id: 'pin_joint' })).toMatchObject({ body: await wikiBody(db, PAGES[0]!) });
    for (const path of ['changes', 'approvals']) expect(await ask(LEAD, 'GET', path)).toBe(404);
  } finally {
    await portal.close();
    await customer.close();
  }
});

it.each([
  ['种类不对', { kind: 'other' as never }, 'record_change_kind_valid'],
  ['同一条的同一种改动已有一个待发布', {}, 'record_changes_pending'],
])('%s时拒绝写入', async (_name, change, constraint) => {
  await ok(merge());
  await expect(db.insert(c.recordChanges).values({ kind: 'term', target: 'conical_pin_tip', title: '示例', payload: { into: null, doubts: [] }, baseHash: 'x', proposedBy: '甲', proposedOn: TODAY, ...change })).rejects.toMatchObject({ cause: { constraint } });
});

const COVERAGE = `${DOMAIN}/records/coverage.yaml`;
const EP = `${FAMILY}/EP90000003.1.yaml`;
const KR = `${FAMILY}/KR1020900000002.yaml`;
const CELL = { domain: 'demo-hinge', slot: 'pin_joint', country: 'DE', query: 'Scharnier AND Stift', dataSource: '示例官方库', result: '一致', note: null };
const cover = (change: object = {}) => call(LEAD, 'POST', 'coverage', { ...CELL, ...change });
const cells = async () => (await get('coverage', 'coverage')).map((r) => [r.country, r.state, r.query]);
const gaps = async (countries: string) => (await get('patents', `patents?domain=demo-hinge&slot=pin_joint&countries=${countries}`)).uncovered;

describe('采集记录', () => {
  it('发布后才算已覆盖；核对人和日期取自登录的账号，90 天后恢复为未覆盖；其他记录不动', async () => {
    const before = text(COVERAGE);
    expect(await gaps('US,DE')).toEqual(['DE']);
    await ok(cover());
    expect(text(COVERAGE)).toBe(before);
    expect(await gaps('US,DE')).toEqual(['DE']);
    expect(await cells()).toEqual([['DE', 'pending', CELL.query], ['DE', 'uncovered', 'Scharnier'], ['US', 'covered', 'hinge AND pin']]);
    expect((await list()).changes).toMatchObject([{ kind: 'coverage', target: 'demo-hinge/pin_joint/DE' }]);
    expect((await publish()).status).toBe(200);
    expect(await gaps('US,DE')).toEqual([]);
    const [us, de] = ['US', 'DE'].map((country) => copy.library().coverage.map((x) => x.record).find((x) => x.country === country));
    expect(us).toMatchObject({ country: 'US', query: 'hinge AND pin' });
    expect(de).toEqual({ country: 'DE', component_slot: 'pin_joint', query: CELL.query, data_source: '示例官方库', searched_on: TODAY, official_check_result: '一致', checked_by: expect.stringMatching(/./), valid_until: '2027-03-25' });
    const later = buildApp({ db, collection: true, today: () => '2027-03-26', publisher: { approve: () => Promise.reject(), publish: () => Promise.reject(), withdraw: () => Promise.reject(), registerCoverage: () => Promise.reject(), registerCheck: () => Promise.reject()} });
    const rows = (await signedIn(later, db, LEAD).inject({ method: 'GET', url: '/api/coverage' })).json() as Api['coverage'];
    expect(rows.map((r) => r.state)).toEqual(['expired', 'expired']);
    await later.close();
  });
  it('没有这个文件的品类新建一份；同一国家和部位再登记的替换待发布的', async () => {
    copy.remove(COVERAGE);
    await copy.save();
    await ok(cover({ result: null }));
    await ok(cover({ result: '不一致', note: '少两件' }));
    expect((await list()).changes).toHaveLength(1);
    expect((await publish()).status).toBe(200);
    expect(copy.library().coverage.map((x) => x.record)).toMatchObject([{ country: 'DE', official_check_result: '不一致', official_check_note: '少两件' }]);
    expect(await cells()).toEqual([['DE', 'uncovered', CELL.query]]);
    expect(await gaps('DE')).toEqual(['DE']);
  });
  it('没有核对的不写核对人，仍是未覆盖', async () => {
    await ok(cover({ result: null, note: '不该留下' }));
    expect((await publish()).status).toBe(200);
    expect((await get('coverage', 'coverage'))[0]).toMatchObject({ country: 'DE', state: 'uncovered', checkedBy: null, officialCheckNote: null });
  });
  it.each([
    ['没有写差异', { result: '不一致', note: ' ' }, '请写明差异'],
    ['没有检索式', { query: ' ' }, '请填写检索式'],
    ['没有数据源', { dataSource: '' }, '请填写数据源'],
    ['地区局不是国家', { country: 'EP' }, 'EP 是地区局代码'],
    ['部位不存在', { slot: 'nope' }, '这个部位已经不在'],
    ['品类不存在', { domain: '../common' }, '这个部位已经不在'],
  ])('不接受：%s', async (_, change, message) => {
    const { status, body } = await cover(change);
    expect([status, body.message]).toEqual([400, expect.stringContaining(message)]);
    expect((await list()).changes).toEqual([]);
  });
  it('登记以后记录又变了的不发布；撤回后恢复原样', async () => {
    await ok(cover());
    swap(COVERAGE, 'query: "Scharnier"', 'query: "Scharniere"');
    await copy.save();
    await refusedToPublish('采集记录又变了');
    await ok(call(LEAD, 'DELETE', `changes/${(await list()).changes[0]!.id}`));
    expect(await cells()).toEqual([['DE', 'uncovered', 'Scharniere'], ['US', 'covered', 'hinge AND pin']]);
  });
});

describe('官方查册', () => {
  const publicationsOf = async (docId: string) => (await get('patent', `patents/${docId}`)).patent.publications;
  const register = async (docId: string, countries: string[], change: object = {}, role: Role = LEAD) =>
    call(role, 'POST', `patents/${docId}/register-check`, { countries, result: '失效', registerName: '示例登记簿', queryRef: 'Q-1', publications: await publicationsOf(docId), ...change });
  const right = async (docId: string, country: string) => (await get('patent', `patents/${docId}`)).rights.find((r) => r.country === country)!;
  const EP_ID = 'EP90000003.1';
  const KR_ID = 'KR1020900000002';

  it('发布后才变白灯，写明查册人、日期、登记簿和编号，移到单独的清单；公开源的状态不改', async () => {
    const before = await right(KR_ID, 'KR');
    await ok(register(KR_ID, ['KR']));
    expect(await right(KR_ID, 'KR')).toEqual(before);
    expect((await get('register', 'register')).find((r) => r.docId === KR_ID)).toMatchObject({ light: 'YELLOW', check: null, pending: { result: '失效', queryRef: 'Q-1' } });
    expect((await publish()).status).toBe(200);
    expect(await right(KR_ID, 'KR')).toMatchObject({ light: 'WHITE', reason: '已查册失效', publicSourceStatus: 'INACTIVE_REPORTED', registerName: '示例登记簿', queryRef: 'Q-1', checkedOn: TODAY, checkedBy: expect.stringMatching(/./) });
    expect((await get('expired', 'patents/expired')).flatMap((f) => f.patents.map((p) => p.docId))).toContain(KR_ID);
    expect(await wikiBody(db, 'source/FAM-DEMO')).toContain('官方查册：示例登记簿 Q-1');
    // 查错了可以重新登记
    await ok(register(KR_ID, ['KR'], { result: '有效', queryRef: 'Q-2' }));
    expect((await publish()).status).toBe(200);
    expect(await right(KR_ID, 'KR')).toMatchObject({ light: 'RED', reason: '已查册有效', queryRef: 'Q-2' });
  });
  it.each(['INACTIVE_REPORTED', 'UNKNOWN'])('公开源是 %s、查得有效的变红灯', async (status) => {
    copy.edit(KR, (d) => { d.rights[0].public_source_status = status; });
    await copy.save();
    await ok(register(KR_ID, ['KR'], { result: '有效' }));
    expect((await publish()).status).toBe(200);
    expect(await right(KR_ID, 'KR')).toMatchObject({ light: 'RED', reason: '已查册有效', publicSourceStatus: status });
  });
  it('只有公开文本的查得有效仍是黄灯；与本公司查得的有效不算不一致', async () => {
    await ok(register(EP_ID, ['DE'], { result: '有效' }));
    expect((await publish()).status).toBe(200);
    expect(await right(EP_ID, 'DE')).toMatchObject({ light: 'YELLOW', reason: expect.stringContaining('已查册有效，未见授权文本') });
    await ok(call(RD, 'POST', `patents/${EP_ID}/customer-checks/DE`, { statusLight: 'RED', registerName: '示例', queryRef: '1', checkedBy: '示例', checkedOn: '2026-12-01', publications: await publicationsOf(EP_ID) }));
    expect(await right(EP_ID, 'DE')).toMatchObject({ light: 'YELLOW', conflict: false });
  });
  it('授权文本还没有换用的，查得有效也变红灯；作废时留下的提示在重新查册后去掉', async () => {
    copy.edit(EP, (d) => { d.publications.push('EP9000003B1'); d.rights[0].note = '已有授权文本 EP9000003B1，还没有换用（2026-12-01），授权以前的查册不再有效，须重新查册'; });
    await copy.save();
    const due = async () => (await getTodo(db, '2026-12-28')).rechecks[0]?.countries ?? [];
    expect(await due()).toContain('DE');
    await ok(register(EP_ID, ['DE'], { result: '有效' }));
    expect((await publish()).status).toBe(200);
    expect(await right(EP_ID, 'DE')).toMatchObject({ statusLight: 'RED', note: '已有授权文本 EP9000003B1，还没有换用（2026-12-01）' });
    expect(await due()).not.toContain('DE');
  });
  it('欧洲专利逐国登记：选中的几国生效，其余生效国仍是黄灯', async () => {
    await ok(register(EP_ID, ['DE', 'FR', 'IT']));
    await ok(register(EP_ID, ['AT'], { result: '有效', queryRef: 'Q-3' }));
    expect((await publish()).status).toBe(200);
    const rights = (await get('patent', `patents/${EP_ID}`)).rights;
    expect(rights.filter((r) => r.light === 'WHITE').map((r) => r.country).sort()).toEqual(['DE', 'FR', 'IT']);
    expect(rights.filter((r) => r.officialRegisterVerified).map((r) => r.country).sort()).toEqual(['AT', 'DE', 'FR', 'IT']);
    expect(rights.length).toBeGreaterThan(30);
    expect(copy.library().families[0]!.patents.find((p) => p.record.doc_id === EP_ID)!.record.rights.at(-1)).toMatchObject({ countries: ['OTHERS'], official_register_verified: false });
  });
  it('待发布时重新登记其中一国，只换这一国；撤回只撤那一项', async () => {
    await ok(register(EP_ID, ['DE', 'FR']));
    await ok(register(EP_ID, ['FR'], { result: '有效', queryRef: 'Q-9' }));
    const { changes } = await list();
    expect(changes.map((x) => [x.target, x.kind === 'register' && x.payload.result])).toEqual([[`${EP_ID}/DE`, '失效'], [`${EP_ID}/FR`, '有效']]);
    await ok(call(LEAD, 'DELETE', `changes/${changes[1]!.id}`));
    expect((await publish()).status).toBe(200);
    expect([(await right(EP_ID, 'DE')).light, (await right(EP_ID, 'FR')).officialRegisterVerified]).toEqual(['WHITE', false]);
  });
  it('登记以后又有新公开文本的不发布', async () => {
    await ok(register(KR_ID, ['KR']));
    copy.edit(KR, (d) => { d.publications.push('KR900000002C1'); });
    await copy.save();
    await refusedToPublish('请重新查册');
  });
  it('审定人看不到采集和查册的改动', async () => {
    await ok(cover());
    await ok(register(KR_ID, ['KR']));
    expect((await call(RD, 'GET', 'approvals')).body).toEqual({});
  });
  it('不接受：没选国家、没写登记簿或编号、没有这一国、外观设计、页面已过期、没有这件专利', async () => {
    const refused = async (sent: ReturnType<typeof call>) => { const { status, body } = await sent; return [status, body.message]; };
    expect(await refused(register(KR_ID, []))).toEqual([400, '请选择国家或地区']);
    expect(await refused(register(KR_ID, ['KR'], { registerName: ' ' }))).toEqual([400, '请填写登记簿']);
    expect(await refused(register(KR_ID, ['KR'], { queryRef: '' }))).toEqual([400, '请填写查询编号']);
    expect(await refused(register(KR_ID, ['US']))).toEqual([400, `${KR_ID} 在 US 没有法律状态，不能登记查册`]);
    expect(await refused(register('CN209000000005', ['CN']))).toEqual([400, expect.stringContaining('外观设计')]);
    expect(await refused(register(KR_ID, ['KR'], { publications: [] }))).toEqual([400, expect.stringContaining('请刷新页面')]);
    expect((await call(LEAD, 'POST', 'patents/NOPE/register-check', { countries: ['KR'], result: '失效', registerName: 'a', queryRef: 'b', publications: [] })).status).toBe(404);
    expect((await get('register', 'register')).some((r) => r.docId === 'CN209000000005')).toBe(false);
    expect((await list()).changes).toEqual([]);
  });
});
