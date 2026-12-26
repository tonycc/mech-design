// 重新处理已处理的文档：换了更好的模型后，人决定过的不丢、不重复，没有人动过的换成新的
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { BusyError, collectionSchema as c, connect, createReport, type Db, getJob, hasPgroonga, holdConclusion, listChanges, listReview, migrateAll, processUpload, reservedRecordIds, retryJob, schema, setKnowledgeEnabled, withdrawChange, withFetchLock } from '@mech-design/server';
import { textHash, type UploadProcess } from '@mech-design/shared';
import { approveKnowledge, correctKnowledge, importLibrary, type JobOptions, knowledgeHash, publishChanges, readLibrary, resolveTerm, reviewer, runNext, uploadFile } from '@mech-design/wiki-compiler';
import { sourceText } from '../../packages/wiki-compiler/src/source-basis.ts';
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
  await db.execute(sql`truncate error_reports, domain_overrides, document_pages, document_conclusions, review_items, uploaded_files, record_changes, releases, ingest_jobs, job_logs, model_settings, model_steps restart identity cascade`);
  copy = new Copy();
  model = new DocumentModel();
  await importLibrary(db, readLibrary(copy.root));
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values((['scan', 'conclusions', 'knowledge_review', 'terms'] as const).map((step) => ({ step, modelId: row!.id })));
});
afterEach(() => copy.disposeFresh());

const by = { by: '示例', on: '2026-12-25' };
const options = (more: Partial<JobOptions> = {}): JobOptions => ({ db, root: copy.root, tools: { fetch: new Site(sampleApps()).fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } }, ...more });
const act = () => reviewer({ db, root: copy.root, runsJobs: true });
const page = (...lines: string[]) => [...lines, ...Array.from({ length: 5 }, (_, i) => `Plain remark ${'abcde'[i]} about the demo hinge, without anything to extract.`)].join('\n');
const file = (refId: string) => copy.path(`domains/demo-hinge/records/knowledge/${refId}.yaml`);
const published = (refId: string): any[] => (existsSync(file(refId)) ? parse(readFileSync(file(refId), 'utf8')).knowledge ?? [] : []);
const said = (refId: string) => published(refId).map((r) => r.statement);
const held = () => db.select().from(c.reviewItems).orderBy(c.reviewItems.id);
const rows = () => db.select().from(c.documentConclusions).orderBy(c.documentConclusions.id);
const logs = async () => (await db.select().from(c.jobLogs)).map((l) => l.message).join('\n');
/** 还没有人处理的 */
const waiting = async () => (await listReview(db)).conclusions;
const titles = async () => (await waiting()).map((x) => x.title).sort();
const drop = async (i = 0) => { const item = (await waiting())[i]!; await act().dropConclusion(item.id, item.version, by); };
const inPortal = async () => (await db.select({ id: schema.designKnowledge.recordId, statement: schema.designKnowledge.statement }).from(schema.designKnowledge)).map((r) => r.statement);

/** 上传并处理好 */
async function processed(...pages: Parameters<typeof buildTestPdf>[0]) {
  const { jobId, upload } = await uploadFile({ db, root: copy.root, runsJobs: true }, { domain: 'demo-hinge', kind: 'handbook', fileName: 'guide.pdf', contentBase64: buildTestPdf(pages).toString('base64'), title: '示例铰链手册', authorOrPublisher: '示例出版社', edition: '2025' } as Parameters<typeof uploadFile>[1]);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  return { id: upload.id, refId: upload.refId!, jobId: jobId! };
}
/** 换了模型：同一件事换一种说法，复核时认得出 */
const nameOf = (text: string) => /\w+/.exec(text)![0];
function reword(more: (said: Said) => Said = (x) => x) {
  model.spoil = (x) => more({ ...x, statement: String(x.statement).replace('的限值为', '不宜超过') });
  model.same = (x, known) => known.find((k) => nameOf(k.statement) === nameOf(x.结论))?.id;
}
async function again(id: number, redo: UploadProcess['redo'] = 'all') {
  const before = model.asked.length;
  await processUpload(db, id, redo);
  expect(await runNext(options())).toMatchObject({ state: 'done' });
  return model.asked.slice(before);
}
/** 机理可以直接标为已核对，设计基线须审定 */
const asMechanism = (x: Said): Said => ({ ...x, kind: 'mechanism' });

describe('重新识别', () => {
  it('只识别不清的页再识别、再拆，其余的页不花钱，已有的结论不变', async () => {
    model.scans = [{ text: 'Wear limit is 0.2 mm' }, { text: 'Gap limit is 0.9 mm', clear: false, problem: '被遮住' }];
    const picture = await scanned(page('x'));
    const { id, refId } = await processed(picture, page('Load limit is 35 N'), picture);
    const first = published(refId);
    expect(first).toHaveLength(2);
    model.scans = [{ text: 'Gap limit is 0.9 mm' }];
    const asked = await again(id, 'unclear');
    expect(asked.map((a) => a.step)).toEqual(['scan', 'conclusions', 'knowledge_review', 'terms']);
    expect(asked[1]!.prompt.split('要提炼的内容：')[1]!.split('后一页的开头')[0]).not.toMatch(/Wear|Load/);
    expect(published(refId).slice(0, 2)).toEqual(first);
    expect(published(refId)[2]).toMatchObject({ value: 0.9, sources: [`${refId}#第 3 页`] });
    await expect(processUpload(db, id, 'unclear')).rejects.toThrow('已经处理过');
  }, 60_000);

  it('仍识别不清的照旧列出，结论不变', async () => {
    model.scans = [{ text: '', clear: false, problem: '被遮住' }];
    const { id, refId, jobId } = await processed(page('Load limit is 35 N'), await scanned(page('x')));
    const first = readFileSync(file(refId), 'utf8');
    model.scans = [{ text: '', clear: false, problem: '还是看不清' }];
    expect((await again(id, 'unclear')).map((a) => a.step)).toEqual(['scan']);
    expect((await getJob(db, jobId))!.document!.unclear).toEqual([{ no: 2, problem: '还是看不清' }]);
    expect(readFileSync(file(refId), 'utf8')).toBe(first);
  }, 60_000);
});

describe('重新拆解', () => {
  it('结果相同的一个字也不改，也不再复核', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm', 'Load limit is 35 N'));
    const before = [readFileSync(file(refId), 'utf8'), await rows(), await held()];
    expect((await again(id)).map((a) => a.step)).toEqual(['conclusions']);
    expect([readFileSync(file(refId), 'utf8'), await rows(), await held()]).toEqual(before);
  });

  it('没有人动过的换成新的，编号不变、不多出一条；新拆出的另加；没有再拆出的保留', async () => {
    model.spoil = (x) => (String(x.statement).startsWith('Extra') ? [] : x);
    const { id, refId } = await processed(page('Wear limit is 0.2 mm', 'Load limit is 35 N', 'Extra limit is 7 N'));
    const first = published(refId);
    expect(first).toHaveLength(2);
    reword();
    const spoil = model.spoil!;
    model.spoil = (x, n) => (String(x.statement).startsWith('Load') ? [] : spoil(x, n));
    await again(id);
    expect(published(refId)).toMatchObject([{ record_id: first[0].record_id, statement: 'Wear 不宜超过 0.2 mm', reviewed_by: null }, first[1], { statement: 'Extra 不宜超过 7 N' }]);
    expect((await rows()).map((r) => [r.recordId, r.settled, r.sameAs])).toEqual(expect.arrayContaining(published(refId).map((r) => [r.record_id, true, null])));
    expect(await rows()).toHaveLength(3);
    expect(await inPortal()).toContain('Wear 不宜超过 0.2 mm');
    expect(await inPortal()).not.toContain('Wear 的限值为 0.2 mm');
    expect(await held()).toEqual([]);
  });

  it('失效模式没有审定的也换成新的', async () => {
    const slot = readLibrary(copy.root).vocabularies.get('demo-hinge')!.componentSlots[0]!.id;
    const failure = (x: Said): Said => ({ ...x, kind: 'failure_mode', slots: [slot], required_measure: '更换销轴', measure_quote: x.quotes });
    model.spoil = failure;
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    reword(failure);
    await again(id);
    expect(published(refId)).toMatchObject([{ kind: 'failure_mode', statement: 'Wear 不宜超过 0.2 mm', severity: null }]);
  });

  it('已核对、已审定、更正过、待发布更正、待处理里改好收录、停用和直接改过文件的都保持原样，新的说法交给人', async () => {
    model.spoil = (x) => (/^(Checked|Edited)/.test(String(x.statement)) ? asMechanism(x) : x);
    const { id, refId } = await processed(page('Checked limit is 1 mm', 'Approved limit is 2 mm', 'Corrected limit is 3 mm', 'Pending limit is 4 mm', 'Edited limit is 5', 'Disabled limit is 6 mm', 'Touched limit is 7 mm', 'Free limit is 8 mm'));
    const idOf = (x: string) => published(refId).find((r) => r.statement.startsWith(x)).record_id as string;
    const versionOf = (x: string) => { const library = readLibrary(copy.root); return knowledgeHash(library, library.knowledge.find((k) => k.record.record_id === x)!.record); };
    const correct = async (x: string) => {
      const target = idOf(x);
      await createReport(db, { targetId: target, description: '示例' } as Parameters<typeof createReport>[1], by);
      const report = (await db.select().from(schema.errorReports)).find((r) => r.targetId === target)!;
      const [row] = await db.select().from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, target));
      await correctKnowledge({ db, root: copy.root }, report.id, { statement: `${row!.statement}（示例更正）`, conditions: row!.conditions, note: '已核实', contentHash: row!.contentHash }, by);
    };
    await act().markKnowledgeReviewed(idOf('Checked'), versionOf(idOf('Checked')), by);
    await approveKnowledge({ db, root: copy.root }, idOf('Approved'), { version: versionOf(idOf('Approved')) }, by);
    await correct('Corrected');
    await publishChanges({ db, root: copy.root }, (await listChanges(db)).checksum, by);
    await correct('Pending');
    const [item] = (await listReview(db)).conclusions;
    await act().editConclusion(item!.id, { version: item!.version, statement: 'Edited 改成 5 mm', conditions: '示例', metric: 'Edited限值', value: 5, unit: 'mm', sources: [`${refId}#第 1 页`], requiredMeasure: undefined }, by);
    await db.insert(schema.domainOverrides).values({ kind: 'knowledge_disabled', targetId: idOf('Disabled'), domainId: 'demo-hinge', setBy: by.by, setOn: by.on });
    writeFileSync(file(refId), readFileSync(file(refId), 'utf8').replace('Touched 的限值为 7 mm', 'Touched 限为 7 mm'));
    const manual = readFileSync(copy.path('domains/demo-hinge/records/knowledge/manual.yaml'), 'utf8');
    const kept = published(refId).slice(0, -1);
    const free = published(refId).at(-1);

    reword((x) => (/^Edited/.test(String(x.statement)) ? { ...asMechanism(x), statement: 'Edited 说的是同一件事', value: null, metric: null } : x));
    await again(id);
    expect(published(refId)).toEqual([...kept, { ...free, statement: 'Free 不宜超过 8 mm' }]);
    expect(readFileSync(copy.path('domains/demo-hinge/records/knowledge/manual.yaml'), 'utf8')).toBe(manual);
    const asked = await waiting();
    expect(asked).toHaveLength(7);
    const all = readLibrary(copy.root).knowledge;
    for (const { title, reason, draft } of asked) expect([title, reason, all.find((k) => k.record.record_id === draft.replaces)!.record.statement]).toEqual([title, expect.stringMatching(/^可能与 DK-MAN-\d+（已(发布|核对|停用)）说的是同一件事：/), expect.stringContaining(nameOf(title))]);
    expect(asked.find((x) => x.title.startsWith('Checked'))!.reason).toContain('（已核对）');
    expect(asked.find((x) => x.title.startsWith('Disabled'))!.reason).toContain('（已停用）');
    expect((await listChanges(db)).changes).toHaveLength(1);
  }, 60_000);

  it('不收录的和从记录里删掉的：换了说法的交给人，写明以前是怎么处理的；原样得出的不再列，编号不给别人用', async () => {
    model.spoil = (x) => (String(x.statement).startsWith('Dropped') ? { ...x, unit: '' } : x);
    const { id, refId } = await processed(page('Dropped limit is 1 mm', 'Kept limit is 2 mm', 'Deleted limit is 3 mm'));
    await drop();
    const last = published(refId).at(-1).record_id;
    const text = readFileSync(file(refId), 'utf8');
    writeFileSync(file(refId), text.slice(0, text.lastIndexOf('  - record_id')));
    await importLibrary(db, readLibrary(copy.root));
    expect(await reservedRecordIds(db)).toContain(last);
    await again(id);
    expect([said(refId), await titles()]).toEqual([['Kept 的限值为 2 mm'], []]);
    expect(await logs()).toContain('3 条与以前的完全相同');
    reword();
    await again(id);
    expect(said(refId)).toEqual(['Kept 不宜超过 2 mm']);
    expect(await waiting()).toMatchObject([{ reason: '可能与 不收录的一条说的是同一件事：Dropped 的限值为 1' }, { reason: '可能与 已删掉的一条说的是同一件事：Deleted 的限值为 3 mm' }].map((x) => ({ reason: expect.stringContaining(x.reason) })));
    expect((await waiting()).some((x) => x.draft.replaces)).toBe(false);
  });

  it('等在待处理里的：不关闭也不覆盖，新的另列一条；没有通过的保留检查理由', async () => {
    model.spoil = (x) => (/^(Good|Bad)/.test(String(x.statement)) ? { ...x, unit: '' } : x);
    const { id, refId } = await processed(page('Good limit is 1 mm', 'Bad limit is 2 mm'));
    const before = await held();
    expect(before).toHaveLength(2);
    reword((x) => (String(x.statement).startsWith('Bad') ? { ...x, unit: '' } : x));
    await again(id);
    expect(published(refId)).toEqual([]);
    const now = await held();
    expect(now.slice(0, 2)).toEqual(before);
    expect(now.slice(2)).toMatchObject([
      { title: 'Good 不宜超过 1 mm', reason: '可能与 在待处理里的一条说的是同一件事：Good 的限值为 1 mm' },
      { title: 'Bad 不宜超过 2 mm', reason: '引文里写的是 2 mm，单位漏填了。相关的旧结论：在待处理里的一条，Bad 的限值为 2 mm' },
    ]);
    // 再得出同样的，不再多列
    await again(id);
    expect(await held()).toEqual(now);
  });

  it('说的是同一件事而数值不同：不自动换；不收录后保持原样，同样的下次不再列', async () => {
    const line = 'Wear limit is 0.2 mm or 0.3 mm';
    model.spoil = (x) => ({ ...x, quotes: [{ page: 1, text: line }] });
    const { id, refId } = await processed(page(line));
    const first = published(refId);
    reword((x) => ({ ...x, statement: 'Wear 不宜超过 0.3 mm', value: 0.3, quotes: [{ page: 1, text: line }] }));
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await waiting()).toMatchObject([{ draft: { replaces: first[0].record_id } }]);
    await again(id);
    expect(await waiting()).toHaveLength(1);
    await drop();
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await waiting()).toEqual([]);
  });

  it('同一处原文、数值相同，复核又没有说是同一件事的：进入待处理，不自动重复发布', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const first = published(refId);
    reword();
    model.same = () => undefined;
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await held()).toMatchObject([{ reason: `可能与 ${first[0].record_id}（已发布）说的是同一件事：Wear 的限值为 0.2 mm` }]);
  });

  it('重拆没有通过的，原来发布的保留，新的进入待处理', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const first = published(refId);
    reword((x) => ({ ...x, unit: '' }));
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await waiting()).toMatchObject([{ reason: `引文里写的是 0.2 mm，单位漏填了。相关的旧结论：${first[0].record_id}（已发布），Wear 的限值为 0.2 mm`, draft: { replaces: first[0].record_id } }]);
  });
});

describe('同一句话得出几条', () => {
  const plain = (x: Said, statement: string): Said => ({ ...x, kind: 'mechanism', statement, value: null, metric: null, unit: null });
  /** 编号按开头的字母认 */
  const byLetter: DocumentModel['same'] = (x, known) => known.find((k) => k.statement[0] === x.结论[0])?.id;

  it('逐条对应的各换各的；一条分成几条时一条也不换，都交给人', async () => {
    model.spoil = (x) => [plain(x, 'A 使磨损加快'), plain(x, 'B 使噪声变大')];
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const [a, b] = published(refId);
    model.spoil = (x) => [plain(x, 'A 会让磨损更快'), plain(x, 'B 会让噪声更大'), plain(x, 'B 还会让振动更大')];
    model.same = byLetter;
    await again(id);
    expect(published(refId)).toMatchObject([{ record_id: a.record_id, statement: 'A 会让磨损更快' }, b]);
    expect(await waiting()).toMatchObject([{ title: 'B 会让噪声更大', draft: { replaces: b.record_id } }, { title: 'B 还会让振动更大', draft: { replaces: b.record_id } }]);
  });

  it('原来的又得出一次、另外多得出一条：原来的不变，多的那条交给人，不管复核说它像谁', async () => {
    model.spoil = (x) => plain(x, 'A 使磨损加快');
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const first = published(refId);
    model.spoil = (x) => [plain(x, 'C 使温度升高'), plain(x, 'A 使磨损加快')];
    await again(id);
    model.spoil = (x) => [plain(x, 'E 使间隙变大'), plain(x, 'A 使磨损加快')];
    model.same = (_, known) => known.find((k) => k.statement[0] === 'A')?.id;
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await titles()).toEqual(['C 使温度升高', 'E 使间隙变大']);
  });

  it('只有复核说是同一件事，引自别处、类型变了或少了单列数值的，都不自动换', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm', 'Load limit is 35 N', 'Gap limit is 3 mm'));
    const first = published(refId);
    const said = (x: Said) => String(x.statement);
    reword((x) => (said(x).startsWith('Wear') ? { ...x, quotes: [{ page: 1, text: 'Plain remark a about the demo hinge' }], statement: 'Wear 与铰链有关', value: null, metric: null, unit: null }
      : said(x).startsWith('Load') ? asMechanism(x) : { ...x, value: null, metric: null, unit: null }));
    await again(id);
    expect(published(refId)).toEqual(first);
    expect((await waiting()).map((x) => x.draft.replaces)).toEqual(first.map((x) => x.record_id));
  });
});

describe('认定是不是同一件事', () => {
  const plain = (x: Said, statement: string): Said => ({ ...x, kind: 'mechanism', statement, value: null, metric: null, unit: null });
  const two = 'Wear limit is 0.2 mm or 0.3 mm';
  const wear = (x: Said, statement: string, more: Partial<Said> = {}): Said => ({ ...x, statement, quotes: [{ page: 1, text: two }], ...more });

  it('原来的又得出一次，另有一条数值不同：不管复核有没有认出来都交给人；没有处理就再来一次也不发布', async () => {
    model.spoil = (x) => wear(x, String(x.statement));
    const { id, refId } = await processed(page(two));
    const first = published(refId);
    const both = (statement: string) => { model.spoil = (x) => [wear(x, String(x.statement)), wear(x, statement, { value: 0.3 })]; };
    both('Wear 不宜超过 0.3 mm');
    await again(id);
    await again(id);
    expect(await titles()).toEqual(['Wear 不宜超过 0.3 mm']);
    model.same = (_, known) => known.find((k) => k.statement.includes('0.3'))?.id;
    both('Wear 最多为 0.3 mm');
    await again(id);
    expect(await titles()).toEqual(['Wear 不宜超过 0.3 mm', 'Wear 最多为 0.3 mm']);
    expect(published(refId)).toEqual(first);
  });

  it('前后两批都给出同一条，其中一条与原来的完全相同：另一条交给人，有没有数值都一样', async () => {
    const pages = ['Wear limit is 0.2 mm', 'Gap limit is 3 mm', 'Load limit is 35 N', 'Speed limit is 4 mm', 'Pitch limit is 5 mm'].map((x) => page(x));
    const second = (x: Said, more: Said): Said | Said[] => (String(x.statement).startsWith('Pitch') ? [x, { ...more, quotes: [{ page: 4, text: 'Speed limit is 4 mm' }] }] : x);
    const { id, refId } = await processed(...pages);
    const first = published(refId);
    model.spoil = (x) => second(x, { ...x, statement: 'Speed 不宜超过 4 mm', metric: 'Speed限值', value: 4 });
    await again(id);
    model.spoil = (x) => second(x, plain(x, '噪声随转速升高'));
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await titles()).toEqual(['Speed 不宜超过 4 mm', '噪声随转速升高']);
    expect((await waiting()).every((x) => x.reason.includes('说的是同一件事：Speed 的限值为 4 mm'))).toBe(true);
  }, 60_000);

  it('与原来的完全相同的一条这次引自另一处，另一批引那一处的也交给人', async () => {
    const pages = ['Wear limit is 0.2 mm', 'Gap limit is 3 mm', 'Load limit is 35 N', 'Speed limit is 4 mm', 'Pitch limit is 5 mm'].map((x) => page(x));
    const other = [{ page: 4, text: 'Plain remark a about the demo hinge' }];
    model.spoil = (x) => (String(x.statement).startsWith('Speed') ? plain(x, 'A 使磨损加快') : x);
    const { id, refId } = await processed(...pages);
    const first = published(refId);
    model.spoil = (x) => (String(x.statement).startsWith('Speed') ? { ...plain(x, 'A 使磨损加快'), quotes: other } : String(x.statement).startsWith('Pitch') ? [x, { ...plain(x, '磨损会更快'), quotes: other }] : x);
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await titles()).toEqual(['磨损会更快']);
  }, 60_000);

  it('待处理里数值写错的，这次改对了：另列一条，旧的留着', async () => {
    model.spoil = (x) => ({ ...x, statement: 'Wear 的限值为 2 mm', value: 2 });
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const [old] = await waiting();
    reword();
    await again(id);
    expect(published(refId)).toEqual([]);
    expect(await waiting()).toEqual([old, expect.objectContaining({ title: 'Wear 不宜超过 0.2 mm' })]);
  });

  it('引文对不上原文的旧结论也认得出，与它有关的交给人', async () => {
    model.spoil = (x) => ({ ...x, quotes: [{ page: 1, text: 'Wear limit would be 0.2 mm' }] });
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const [old] = await waiting();
    reword();
    model.same = () => undefined;
    await again(id);
    expect(published(refId)).toEqual([]);
    expect(await waiting()).toMatchObject([old!, { title: 'Wear 不宜超过 0.2 mm', reason: expect.stringContaining('在待处理里的一条') }]);
  });

  it('复核指出的编号都记下：原文不支持的、没有说清楚的、整组没有结果的、改了几次以后的', async () => {
    model.spoil = (x) => plain(x, 'A 使磨损加快');
    model.judge = () => '原文没有这样写';
    const { id } = await processed(page('Wear limit is 0.2 mm'));
    await drop();
    model.same = (_, known) => known.find((k) => k.statement.startsWith('A 使磨损加快'))?.id;
    const elsewhere = (x: Said, statement: string, text = 'Plain remark a about the demo hinge') => ({ ...plain(x, statement), quotes: [{ page: 1, text }] });
    model.spoil = (x) => elsewhere(x, 'A 会让磨损更快');
    await again(id);
    // 最后一次改坏了、没有再复核
    model.spoil = (x, attempt) => elsewhere(x, 'A 会让磨损变快', attempt < 3 ? 'Plain remark b about the demo hinge' : 'No such words at all');
    await again(id);
    // 说支持却又写了意见，两次都没有说清楚
    model.special = (step, prompt) => (step === 'knowledge_review' ? reply({ reviews: [{ id: 'K1', supported: true, problem: '措辞略有出入', same_as: /^(D\d+)｜A 使磨损加快/m.exec(prompt)![1] }] }) : undefined);
    model.spoil = (x) => elsewhere(x, 'A 大概会加快磨损');
    const { jobId } = (await processUpload(db, id, 'all'))!;
    expect(await runNext(options())).toMatchObject({ state: 'failed' });
    // 整组没有结果，停下以前也已经存好；重试时没有再指出
    expect((await rows()).filter((x) => !x.settled)).toMatchObject([{ sameAs: expect.any(Number) }]);
    model.special = (step) => (step === 'knowledge_review' ? reply({ reviews: [] }) : undefined);
    await retryJob(db, jobId);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    const all = await waiting();
    expect(all.map((x) => x.title)).toEqual(['A 会让磨损更快', 'A 会让磨损变快', 'A 大概会加快磨损']);
    for (const x of all) expect(x.reason).toMatch(/。相关的旧结论：不收录的一条，A 使磨损加快/);
  });

  it('从记录里删掉的，编号后来给了引用同一份文件的别的结论：仍当作删掉的，不重新发布，也不动别的那一条', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const [a] = published(refId);
    writeFileSync(file(refId), stringify({ knowledge: [] }));
    const manual = 'domains/demo-hinge/records/knowledge/manual.yaml';
    copy.write(manual, stringify({ knowledge: [{ record_id: a.record_id, kind: 'mechanism', statement: 'Noise 在润滑不足时变大', sources: a.sources, conditions: '示例', credibility: '示例', reviewed_by: null }] })).pages();
    await importLibrary(db, readLibrary(copy.root));
    const before = readFileSync(copy.path(manual), 'utf8');
    reword();
    await again(id);
    expect(published(refId)).toEqual([]);
    expect(await waiting()).toMatchObject([{ reason: '可能与 已删掉的一条说的是同一件事：Wear 的限值为 0.2 mm' }]);
    expect(readFileSync(copy.path(manual), 'utf8')).toBe(before);
  });

  it('同一句话有两条在待处理里：先写复核指出的那一条，两条都不动', async () => {
    model.spoil = (x) => [{ ...x, statement: 'Load 甲处不大于 35 N', unit: '' }, { ...x, statement: 'Load 乙处的限值为 35 N', unit: '' }];
    const { id } = await processed(page('Load limit is 35 N'));
    const before = await waiting();
    model.spoil = (s) => ({ ...s, statement: 'Load 丙处的限值为 35 N' });
    model.same = (_, known) => known.find((k) => k.statement.includes('甲'))?.id;
    await again(id);
    const now = await waiting();
    expect(now.slice(0, 2)).toEqual(before);
    expect(now.slice(2)).toMatchObject([{ title: 'Load 丙处的限值为 35 N', reason: '可能与 在待处理里的一条、在待处理里的一条说的是同一件事：Load 甲处不大于 35 N；Load 乙处的限值为 35 N' }]);
  });

  it('换掉以后没有内容再用到的候选用语一并删去；别的结论还在用的、已有处理决定的和正式用语不删', async () => {
    const words = () => readLibrary(copy.root).vocabularies.get('demo-hinge')!.terms.map((t) => t.id);
    const { id, refId } = await processed(page('Wear limit is 0.2 mm', 'Load limit is 35 N'));
    const before = words();
    expect(before).toContain('cup');
    const load = published(refId)[1];
    const change = (text: string, only?: string) => {
      reword();
      model.spoil = (x) => (only && !String(x.statement).startsWith(only) ? [] : { ...x, statement: String(x.statement).replace('的限值为', text) });
    };
    model.terms = ['two_leaves'];
    change('不宜超过', 'Wear');
    await again(id);
    expect(published(refId)).toMatchObject([{ statement: 'Wear 不宜超过 0.2 mm' }, load]);
    expect(words()).toEqual(before);
    await resolveTerm({ db, root: copy.root }, 'cup', { into: null, sameScope: false }, by);
    change('最多为');
    await again(id);
    expect(words()).toEqual(before);
    await withdrawChange(db, (await listChanges(db)).changes[0]!.id);
    model.terms = ['cup'];
    change('不得超过');
    await again(id);
    expect(words()).toContain('cup');
    model.terms = ['two_leaves'];
    change('须小于');
    await again(id);
    expect(said(refId)).toEqual(['Wear 须小于 0.2 mm', 'Load 须小于 35 N']);
    expect(words()).toEqual(before.filter((t) => t !== 'cup'));
  }, 60_000);

  it('改过以后引到别的页，复核指出的旧结论仍给它对照；给了对照却没有再指出的才算没有', async () => {
    model.spoil = (x) => plain(x, 'A 使磨损加快');
    model.judge = () => '原文没有这样写';
    const other = page('Gap remark is far away from the first page');
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'), other);
    await drop();
    // 第一次说原文不支持，改过以后引自第 2 页，说法也不同
    const moved = async (statement: string, text: string, points: (n: number) => boolean) => {
      let n = 0;
      model.judge = () => (n++ ? null : '引文不支持');
      model.same = (_, known) => (points(n) ? known.find((k) => k.statement.startsWith('A 使磨损加快'))?.id : undefined);
      model.spoil = (x, attempt) => (attempt > 1 ? { ...plain(x, statement), quotes: [{ page: 2, text }] } : plain(x, `${statement}了`));
      await again(id);
    };
    await moved('A 会让磨损更快', 'Gap remark is far away', () => true);
    expect(published(refId)).toEqual([]);
    expect(await waiting()).toMatchObject([{ title: 'A 会让磨损更快', reason: '可能与 不收录的一条说的是同一件事：A 使磨损加快' }]);
    await drop();
    await moved('Noise 随转速升高', 'Plain remark c about', (n) => n === 1);
    expect(said(refId)).toEqual(['Noise 随转速升高']);
  });

  it.each([['漏写', undefined], ['写了清单里没有的编号', 'D999']])('复核指出过以后，再复核时%s的，仍按以前指出的交给人', async (_, sameAs) => {
    model.spoil = (x) => plain(x, 'A 使磨损加快');
    model.judge = () => '原文没有这样写';
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'), page('Gap remark is far away from the first page'));
    await drop();
    let n = 0;
    model.special = (step, prompt) => {
      if (step !== 'knowledge_review') return undefined;
      const known = /^(D\d+)｜A 使磨损加快/m.exec(prompt)![1];
      return reply({ reviews: [n++ ? { id: 'K1', supported: true, problem: '', same_as: sameAs } : { id: 'K1', supported: false, problem: '引文不支持', same_as: known }] });
    };
    model.spoil = (x, attempt) => (attempt > 1 ? { ...plain(x, 'A 会让磨损更快'), quotes: [{ page: 2, text: 'Gap remark is far away' }] } : plain(x, 'A 会让磨损更快了'));
    await again(id);
    expect(n).toBe(2);
    expect(published(refId)).toEqual([]);
    expect(await waiting()).toMatchObject([{ title: 'A 会让磨损更快', reason: '可能与 不收录的一条说的是同一件事：A 使磨损加快' }]);
  });

  it('没有写明结论的不当作完全相同，仍进入待处理', async () => {
    model.spoil = (x) => ({ ...x, statement: '' });
    const { id } = await processed(page('Wear limit is 0.2 mm'));
    const before = await waiting();
    expect(before).toHaveLength(1);
    await again(id);
    const now = await waiting();
    expect([now.length, now[0]]).toEqual([2, before[0]]);
    expect(now[1]!.reason).toContain('。相关的旧结论：在待处理里的一条，没有写明结论');
  });

  it('对应用语没有做成的：自动换掉时沿用原来的用语，候选用语不删；确实没有用语的才清理', async () => {
    const words = () => readLibrary(copy.root).vocabularies.get('demo-hinge')!.terms.map((t) => t.id);
    const termsOf = async () => (await rows()).map((r) => r.terms?.map((t) => t.id));
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    expect([words().includes('cup'), await termsOf()]).toEqual([true, [['cup']]]);
    const change = (text: string) => { reword(); model.spoil = (x) => ({ ...x, statement: String(x.statement).replace('的限值为', text) }); };
    change('不宜超过');
    model.special = (step) => (step === 'terms' ? reply({ wrong: true }) : undefined);
    await again(id);
    expect(await logs()).toContain('没有对应上标准用语');
    expect([said(refId), words().includes('cup'), await termsOf()]).toEqual([['Wear 不宜超过 0.2 mm'], true, [['cup']]]);
    model.special = undefined;
    model.terms = [];
    change('最多为');
    await again(id);
    expect([said(refId), words().includes('cup'), await termsOf()]).toEqual([['Wear 最多为 0.2 mm'], false, [[]]]);
  });
});

describe('处理与已发布的一条有关的', () => {
  const line = 'Wear limit is 0.2, 0.3 or 0.4 mm';
  const wear = (x: Said, value: number, statement = `Wear 不宜超过 ${value} mm`): Said => ({ ...x, statement, value, metric: 'Wear限值', unit: 'mm', quotes: [{ page: 1, text: line }] });
  const DESCRIPTION = 'US90000001#description';
  /** O 已发布，得出数值不同的几条，都指向 O */
  async function asked(...values: number[]) {
    model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('没有通过的结论') ? reply({ language: 'en', conclusions: said_.map((v) => wear({ kind: 'baseline', conditions: '', slots: [], symptoms: [] }, v)) }) : undefined);
    let said_ = [0.2];
    const { id, refId } = await processed(page(line));
    const [first] = published(refId);
    return { id, refId, first, next: async () => { said_ = values; model.same = (_, known) => known.find((k) => k.statement.includes('0.2'))?.id; await again(id); return waiting(); } };
  }
  const edit = (item: Awaited<ReturnType<typeof waiting>>[number], asNew?: boolean) => {
    const { statement, metric, value, unit, sources } = item.draft.record;
    return act().editConclusion(item.id, { version: item.version, statement, conditions: '示例', metric, value: value!, unit, sources: sources!, requiredMeasure: undefined, ...(asNew === undefined ? {} : { asNew }) }, by);
  };

  it('换掉时留住别处给它补充的来源、引文和人加的部位', async () => {
    const { refId, next } = await asked(0.3);
    const extra = { source_quotes: [{ source: DESCRIPTION, text: 'The pin is lubricated by an oil groove.' }], source_basis: { texts: { [DESCRIPTION]: textHash(sourceText(readLibrary(copy.root), DESCRIPTION)!) } }, applies_to: { component_slots: ['pin_joint'], architectures: ['butt_hinge'] } };
    const content = parse(readFileSync(file(refId), 'utf8'));
    Object.assign(content.knowledge[0], extra, { sources: [...content.knowledge[0].sources, DESCRIPTION] });
    writeFileSync(file(refId), stringify(content));
    copy.pages();
    await importLibrary(db, readLibrary(copy.root));
    const [item] = await next();
    // 另存的不带别处的来源
    expect(item!.draft.record.sources).toEqual([`${refId}#第 1 页`]);
    await edit(item!, false);
    expect(published(refId)).toMatchObject([{ record_id: content.knowledge[0].record_id, value: 0.3, sources: [`${refId}#第 1 页`, DESCRIPTION], ...extra }]);
  });

  it('几条都指向同一条已发布的：换掉以后，另一条不能再盖上去，可以另存', async () => {
    const { refId, first, next } = await asked(0.3, 0.4);
    const [a, b] = await next();
    expect([a!.draft.replaces, b!.draft.replaces]).toEqual([first.record_id, first.record_id]);
    await edit(a!, false);
    const changed = published(refId);
    expect(changed).toMatchObject([{ record_id: first.record_id, value: 0.3 }]);
    await expect(edit(b!, false)).rejects.toThrow(`${first.record_id} 在这之后改过，请先查看现在的内容`);
    expect(published(refId)).toEqual(changed);
    await edit(b!, true);
    expect(published(refId)).toEqual(changed);
    const own = readLibrary(copy.root).knowledge.map((k) => k.record).filter((k) => k.metric === 'Wear限值');
    expect(own.map((k) => k.value).sort()).toEqual([0.3, 0.4]);
    expect(new Set(own.map((k) => k.record_id)).size).toBe(2);
    expect(await waiting()).toEqual([]);
  });

  it('复核指出的是待处理或不收录的那一条，同一处已发布的仍可以换掉，也可以另存', async () => {
    const { id, refId, first, next } = await asked(0.3);
    await next();
    const speak = (...values: [number, string][]) => {
      model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('没有通过的结论') ? reply({ language: 'en', conclusions: values.map(([v, text]) => wear({ kind: 'baseline', conditions: '', slots: [], symptoms: [] }, v, text)) }) : undefined);
      model.same = (_, known) => known.find((k) => k.statement.startsWith('Wear 不宜超过 0.3 mm'))?.id;
    };
    speak([0.3, 'Wear 最多为 0.3 mm']);
    await again(id);
    await drop();
    speak([0.3, 'Wear 须小于 0.3 mm']);
    await again(id);
    const [a, b] = await waiting();
    expect([a!.draft.replaces, b!.draft.replaces]).toEqual([first.record_id, first.record_id]);
    expect(a!.reason).toMatch(/^可能与 在待处理里的一条、DK-MAN-\d+（已发布）/);
    expect(b!.reason).toMatch(/^可能与 不收录的一条、DK-MAN-\d+（已发布）/);
    await edit(a!, true);
    expect(published(refId)).toEqual([first]);
    await edit(b!, false);
    expect(published(refId)).toMatchObject([{ record_id: first.record_id, statement: 'Wear 须小于 0.3 mm' }]);
  });

  it('原来那一条已经从记录里删掉的不能换，可以另存；与已发布的无关的没有“另存”', async () => {
    const { refId, next } = await asked(0.3);
    const [item] = await next();
    writeFileSync(file(refId), stringify({ knowledge: [] }));
    await expect(edit(item!, false)).rejects.toThrow('已经不在记录里');
    await edit(item!, true);
    expect(readLibrary(copy.root).knowledge.filter((k) => k.record.metric === 'Wear限值')).toHaveLength(1);
    await holdConclusion(db, '示例', { domain: 'demo-hinge', record: { ...item!.draft.record, statement: '示例' } });
    await expect(edit((await waiting())[0]!, true)).rejects.toThrow('不能另存');
  });

  it('同一轮里已换成新说法的，另一条依据的是换过以后的内容', async () => {
    model.spoil = (x) => wear(x, 0.2, 'Wear 的限值为 0.2 mm');
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'.replace('0.2 mm', '0.2, 0.3 or 0.4 mm')));
    model.spoil = (x) => [wear(x, 0.2), wear(x, 0.3)];
    model.same = (_, known) => known.find((k) => k.statement.includes('0.2'))?.id;
    await again(id);
    expect(said(refId)).toEqual(['Wear 不宜超过 0.2 mm']);
    const [item] = await waiting();
    expect(item!.reason).toContain('Wear 不宜超过 0.2 mm');
    await edit(item!, false);
    expect(said(refId)).toEqual(['Wear 不宜超过 0.3 mm']);
  });

  const reopen = () => db.update(c.reviewItems).set({ action: null, handledBy: null, handledOn: null }).where(eq(c.reviewItems.action, 'edited'));
  const hashOf = (id: string) => { const library = readLibrary(copy.root); return knowledgeHash(library, library.knowledge.find((k) => k.record.record_id === id)!.record); };
  const approve = async (id: string) => {
    await approveKnowledge({ db, root: copy.root }, id, { version: hashOf(id) }, by);
    await publishChanges({ db, root: copy.root }, (await listChanges(db)).checksum, by);
  };

  it('“保存为”必须选一项，没有选的不保存', async () => {
    const { refId, first, next } = await asked(0.3);
    const [item] = await next();
    await expect(edit(item!)).rejects.toThrow('请选择换掉还是另存');
    expect(published(refId)).toEqual([first]);
    expect(await waiting()).toHaveLength(1);
  });

  it('后来核对或审定过的，内容没有变也不能换掉，核对不丢', async () => {
    const { refId, first, next } = await asked(0.3);
    const [item] = await next();
    await approve(first.record_id);
    const approved = published(refId);
    expect(approved).toMatchObject([{ reviewed_by: by.by, value: 0.2 }]);
    await expect(edit(item!, false)).rejects.toThrow(`${first.record_id} 在这之后改过，请先查看现在的内容`);
    expect(published(refId)).toEqual(approved);
    await edit(item!, true);
  });

  it('列出时就已审定的可以换掉，换掉以后须重新审定', async () => {
    const { refId, first, next } = await asked(0.3);
    await approve(first.record_id);
    const [item] = await next();
    expect(item!.reason).toContain('（已核对）');
    await edit(item!, false);
    expect(published(refId)).toMatchObject([{ record_id: first.record_id, value: 0.3, reviewed_by: null }]);
    expect(published(refId)[0]).not.toHaveProperty('reviewed_hash');
  });

  it('写好以后中断的可以再保存一次；其间又审定过的不行', async () => {
    const { refId, first, next } = await asked(0.3);
    const [item] = await next();
    await edit(item!, false);
    const changed = published(refId);
    await reopen();
    await edit(item!, false);
    expect(published(refId)).toEqual(changed);
    await reopen();
    await approve(first.record_id);
    const approved = published(refId);
    await expect(edit(item!, false)).rejects.toThrow('在这之后改过');
    expect(published(refId)).toEqual(approved);
  });

  it('文件改过而没有发布的：不能换，先把现在的内容发布出来给人看', async () => {
    const { refId, next } = await asked(0.3);
    const [item] = await next();
    writeFileSync(file(refId), readFileSync(file(refId), 'utf8').replace('不宜超过 0.2 mm', '须小于 0.2 mm'));
    copy.pages();
    await expect(edit(item!, false)).rejects.toThrow('在这之后改过');
    expect(await inPortal()).toContain('Wear 须小于 0.2 mm');
  });

  it('已停用的：理由里写明，不能换掉，恢复后可以换', async () => {
    const { refId, first, next } = await asked(0.3, 0.4);
    await setKnowledgeEnabled(db, first.record_id, false, by);
    const [a, b] = await next();
    expect(a!.reason).toBe(`可能与 ${first.record_id}（已停用）说的是同一件事：Wear 不宜超过 0.2 mm`);
    await expect(edit(a!, false)).rejects.toThrow(`${first.record_id} 已停用，请先恢复，或选“另存一条”`);
    expect(published(refId)).toEqual([first]);
    await edit(a!, true);
    await setKnowledgeEnabled(db, first.record_id, true, by);
    await edit(b!, false);
    expect(published(refId)).toMatchObject([{ record_id: first.record_id, value: 0.4 }]);
  });

  it.each([['保持原样', (item: Parameters<typeof edit>[0]) => act().dropConclusion(item.id, item.version, by)], ['另存一条', (item: Parameters<typeof edit>[0]) => edit(item, true)]])('选过“%s”的，算人决定过，以后不自动换掉', async (_, decide) => {
    const { id, refId, first, next } = await asked(0.3);
    const [item] = await next();
    await decide(item!);
    model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('没有通过的结论') ? reply({ language: 'en', conclusions: [wear({ kind: 'baseline', conditions: '', slots: [], symptoms: [] }, 0.2, 'Wear 最多为 0.2 mm')] }) : undefined);
    model.same = (_, known) => known.find((k) => k.statement.startsWith('Wear 不宜超过 0.2'))?.id;
    await again(id);
    expect(published(refId)).toEqual([first]);
    expect(await waiting()).toMatchObject([{ title: 'Wear 最多为 0.2 mm', draft: { replaces: first.record_id } }]);
  });

  it('一条与几条已发布的有关：不管选哪一项，其余几条也算人决定过，以后不自动换掉', async () => {
    const plain = (x: Said, statement: string): Said => ({ ...x, kind: 'mechanism', statement, value: null, metric: null, unit: null });
    model.spoil = (x) => [plain(x, 'A 使磨损加快'), plain(x, 'B 使噪声变大')];
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const first = published(refId);
    model.spoil = (x) => plain(x, 'C 使磨损和噪声都变大');
    await again(id);
    const [item] = await waiting();
    for (const r of first) expect(item!.reason).toContain(r.record_id);
    await drop();
    // 没有写进 replaces 的那一条
    const other = first.find((r) => r.record_id !== item!.draft.replaces);
    model.spoil = (x) => plain(x, `${other.statement[0]} 换了说法`);
    model.same = (_, known) => known.find((k) => k.statement.startsWith(other.statement))?.id;
    await again(id);
    expect(published(refId)).toEqual(first);
    expect(await waiting()).toMatchObject([{ title: `${other.statement[0]} 换了说法`, draft: { replaces: other.record_id } }]);
  });

  it('换掉时不留原来由模型标错的部位', async () => {
    const list = (said: Said) => { model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('没有通过的结论') ? reply({ language: 'en', conclusions: [said] }) : undefined); };
    list({ ...wear({ kind: 'mechanism', conditions: '', symptoms: [] }, 0.2), slots: ['pin_joint'] });
    const { id, refId } = await processed(page(line));
    const [first] = published(refId);
    expect(first.applies_to).toEqual({ component_slots: ['pin_joint'], architectures: [] });
    // 核对过的：没有再动过部位，仍是模型写的
    await act().markKnowledgeReviewed(first.record_id, hashOf(first.record_id), by);
    list({ ...wear({ kind: 'mechanism', conditions: '', symptoms: [] }, 0.3), slots: [] });
    await again(id);
    const [item] = await waiting();
    await edit(item!, false);
    expect(published(refId)).toMatchObject([{ record_id: first.record_id, value: 0.3 }]);
    expect(published(refId)[0]).not.toHaveProperty('applies_to');
  });

  it('预定的编号是已有那一条的：那一条后来删掉了，另存时另取编号', async () => {
    const { refId, first, next } = await asked(0.3);
    const [item] = await next();
    await db.execute(sql.raw(`create function fail_import() returns trigger language plpgsql as $$ begin raise exception '模拟导入失败'; end $$; create trigger fail_import before insert on domain_vocabularies execute function fail_import()`));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(edit(item!, false)).rejects.toThrow('没有发布成功');
    } finally {
      quiet.mockRestore();
      await db.execute(sql.raw('drop trigger fail_import on domain_vocabularies; drop function fail_import()'));
    }
    expect((await held()).at(-1)!.target).toBe(first.record_id);
    writeFileSync(file(refId), stringify({ knowledge: [] }));
    copy.pages();
    await importLibrary(db, readLibrary(copy.root));
    await edit(item!, true);
    const own = readLibrary(copy.root).knowledge.map((k) => k.record).filter((k) => k.metric === 'Wear限值');
    expect(own).toMatchObject([{ value: 0.3 }]);
    expect(own[0]!.record_id).not.toBe(first.record_id);
  });

  it('上次已经另存、写好后中断的，不能再改选换掉而多出一条', async () => {
    const { refId, first, next } = await asked(0.3);
    const [item] = await next();
    await edit(item!, true);
    await reopen();
    await expect(edit(item!, false)).rejects.toThrow('请选“另存一条”');
    expect(published(refId)).toEqual([first]);
    await edit(item!, true);
    expect(readLibrary(copy.root).knowledge.filter((k) => k.record.metric === 'Wear限值')).toHaveLength(2);
  });
});

it('出处已经不在记录里：不花钱就停下说明', async () => {
  const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
  const refs = readLibrary(copy.root).references.find((r) => r.record.ref_id === refId)!;
  const content = parse(readFileSync(copy.path(refs.where), 'utf8'));
  writeFileSync(copy.path(refs.where), stringify({ ...content, references: content.references.filter((r: { ref_id: string }) => r.ref_id !== refId) }));
  await processUpload(db, id, 'all');
  const asked = model.asked.length;
  expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('出处已不在记录里') });
  expect(model.asked.length).toBe(asked);
});

describe('中断与重复点击', () => {
  const pages = Array.from({ length: 6 }, (_, i) => page(`Item${i + 1} limit is ${i + 1} mm`));
  it('模型中途连不上：原来的照常可用、只列原来的；重试接着做，已拆的不重拆', async () => {
    const { id, refId } = await processed(...pages);
    const before = [readFileSync(file(refId), 'utf8'), (await inPortal()).sort()];
    reword();
    model.special = (step, prompt) => (step === 'conclusions' && !prompt.includes('page 写 1】') ? failWith(401) : undefined);
    const { jobId } = (await processUpload(db, id, 'all'))!;
    expect(await runNext(options())).toMatchObject({ state: 'failed' });
    expect([readFileSync(file(refId), 'utf8'), (await inPortal()).sort()]).toEqual(before);
    const shown = (await getJob(db, jobId))!.document!;
    expect([shown.processed, shown.split, shown.conclusions.length]).toEqual([false, 4, 6]);
    expect(await rows()).toHaveLength(10);
    // 没有做完时再点，接着做，不从头来
    expect(await processUpload(db, id, 'all')).toEqual({ jobId });
    expect((await getJob(db, jobId))!.document!.split).toBe(4);
    model.special = undefined;
    const asked = model.asked.length;
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(model.asked.slice(asked).filter((a) => a.step === 'conclusions')).toHaveLength(1);
    expect(said(refId)).toEqual(Array.from({ length: 6 }, (_, i) => `Item${i + 1} 不宜超过 ${i + 1} mm`));
  }, 60_000);

  it('写入时等不到锁或数据库出错：什么都不变，重试直接发布', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'));
    const before = readFileSync(file(refId), 'utf8');
    reword();
    const { jobId } = (await processUpload(db, id, 'all'))!;
    let free!: () => void;
    let holding: Promise<void> | undefined;
    model.special = async (step) => {
      if (step === 'terms') await new Promise<void>((taken) => { holding = withFetchLock(db, () => { taken(); return new Promise<void>((r) => { free = r; }); }); });
      return undefined;
    };
    await expect(runNext(options({ waitMs: 500 }))).rejects.toThrow(BusyError);
    free();
    await holding;
    model.special = undefined;
    expect(readFileSync(file(refId), 'utf8')).toBe(before);
    const asked = model.asked.length;
    await db.execute(sql`create function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
    await db.execute(sql`create trigger refuse before insert or update or delete on design_knowledge for each row execute function refuse()`);
    try {
      expect(await runNext(options())).toMatchObject({ state: 'failed', problem: expect.stringContaining('记录已还原') });
    } finally {
      await db.execute(sql`drop trigger refuse on design_knowledge`);
      await db.execute(sql`drop function refuse()`);
    }
    expect(readFileSync(file(refId), 'utf8')).toBe(before);
    expect((await rows()).filter((r) => r.settled)).toHaveLength(1);
    await retryJob(db, jobId);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(said(refId)).toEqual(['Wear 不宜超过 0.2 mm']);
    expect(await rows()).toHaveLength(1);
    expect(model.asked.length).toBe(asked);
  }, 60_000);

  it('重拆时有一页始终不行：原来的结论保留，以后单独重试也不重复', async () => {
    const { id, refId } = await processed(page('Wear limit is 0.2 mm'), page('Load limit is 35 N'));
    reword();
    model.special = (step, prompt) => (step === 'conclusions' && prompt.split('要提炼的内容')[1]!.split('后一页的开头')[0]!.includes('Load limit') ? reply({ nothing: 1 }) : undefined);
    await again(id);
    expect(said(refId)).toEqual(['Wear 不宜超过 0.2 mm', 'Load 的限值为 35 N']);
    model.special = undefined;
    await again(id, 'failed');
    expect(said(refId)).toEqual(['Wear 不宜超过 0.2 mm', 'Load 不宜超过 35 N']);
    expect(await held()).toEqual([]);
  });

  it('重复点击只有一个任务；任务正在结束时拒绝，不留下没有人做的文件', async () => {
    const { id, jobId } = await processed(page('Wear limit is 0.2 mm'));
    const clicks = await Promise.all([processUpload(db, id, 'all'), processUpload(db, id, 'all')]);
    clicks.push(await processUpload(db, id, 'unclear'));
    expect(new Set(clicks.map((x) => x!.jobId)).size).toBe(1);
    expect(await db.$count(c.ingestJobs, eq(c.ingestJobs.state, 'queued'))).toBe(1);
    expect(await runNext(options())).toMatchObject({ state: 'done' });
    expect(await runNext(options())).toBeUndefined();
    await db.update(c.ingestJobs).set({ state: 'running' }).where(eq(c.ingestJobs.id, jobId));
    await expect(processUpload(db, id, 'all')).rejects.toThrow('正在结束');
    expect((await db.select().from(c.uploadedFiles))[0]!.processedAt).not.toBeNull();
  });
});
