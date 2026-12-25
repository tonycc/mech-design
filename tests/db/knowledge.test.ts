import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { eq, isNotNull, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { collectionSchema as c, connect, createReport, type Db, findBySymptom, getJob, hasPgroonga, listChanges, listKnowledge, migrateAll, requestExtraction, retryJob } from '@mech-design/server';
import { recordHash } from '@mech-design/shared';
import { approveKnowledge, checkLibrary, correctKnowledge, fetchNow, importLibrary, type JobOptions, knowledgeHash, publishChanges, readLibrary, reviewer, runBackground, runNext } from '@mech-design/wiki-compiler';
import { failWith } from '../document-model.ts';
import { type Item, KnowledgeModel } from '../knowledge-model.ts';
import { Copy, DOMAIN, FAMILY } from '../library.ts';
import { Model } from '../model.ts';
import { sampleApps, Site } from '../patent-site.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let copy: Copy;
let model: KnowledgeModel;

const FAM = 'FAM-DEMO';
const FILE = `${DOMAIN}/records/knowledge/${FAM}-extracted.yaml`;
const WEAR = 'The pin wears because dust enters the hole.';
const GAP = 'The sleeve gap is 0.2 mm.';
const SAG = 'The leaf sags unless the pin is pressed in.';
const by = { by: '测试账号', on: '2026-12-20' };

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
  await db.execute(sql`truncate error_reports, extracted_conclusions, knowledge_extractions, review_items, record_changes, releases, background_problems, ingest_jobs, job_logs, model_settings, model_steps, data_sources restart identity cascade`);
  copy = new Copy();
  model = new KnowledgeModel();
  describeIn(`Door hinge. ${WEAR} ${GAP} ${SAG}`);
  // 另两件拆不成，不等它们
  for (const id of ['EP90000003.1', 'DE209000000004']) copy.edit(`${FAMILY}/${id}.yaml`, (d) => { d.split_problem = '示例'; });
  await publish();
  await useModels();
});
afterEach(() => copy.dispose());

const publish = () => importLibrary(db, readLibrary(copy.root));
const describeIn = (text: string) => copy.edit(`${FAMILY}/US90000001.text.json`, (d) => { d.description = text; });
async function useModels() {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values((['knowledge', 'knowledge_review'] as const).map((step) => ({ step, modelId: row!.id })));
}
const options = (more: Partial<JobOptions> = {}): JobOptions => ({ db, root: copy.root, tools: { fetch: new Site(sampleApps()).fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } }, ...more });
const run = async () => (await runNext(options()))!;
async function extract() {
  expect(await requestExtraction(db, FAM)).toBe(true);
  const done = await run();
  expect(done).toMatchObject({ state: 'done' });
  return done;
}
/** 来源改过以后由后台发现并重新提炼；没有要做的返回 undefined */
async function update() {
  expect(await runBackground(options(), 'knowledge')).toBe(true);
  return runNext(options());
}
const records = (): any[] => (existsSync(copy.path(FILE)) ? parse(readFileSync(copy.path(FILE), 'utf8')).knowledge : []);
const find = (part: string) => records().find((r) => r.statement.includes(part));
/** 不含标为已核对的处理记录 */
const held = () => db.select().from(c.reviewItems).where(isNotNull(c.reviewItems.draft)).orderBy(c.reviewItems.id);
const review = () => reviewer({ db, root: copy.root, runsJobs: true });
const hashOf = (id: string) => { const l = readLibrary(copy.root); return knowledgeHash(l, l.knowledge.find((k) => k.record.record_id === id)!.record); };
const inDb = async (id: string) => (await db.execute<any>(sql`select * from design_knowledge where record_id = ${id}`)).rows[0];
const mark = (id: string) => review().markKnowledgeReviewed(id, hashOf(id), by);
const noErrors = () => expect(checkLibrary(readLibrary(copy.root)).filter((i) => i.level === 'error')).toEqual([]);

it('从说明书和各国权利要求提炼，连同逐字引文自动发布，标明没有实测、未经审核', async () => {
  const { job } = await extract();
  noErrors();
  expect(find('pin 的磨损')).toMatchObject({
    record_id: 'DK-MAN-001', kind: 'mechanism', sources: ['US90000001#description'], source_quotes: [{ source: 'US90000001#description', text: WEAR }], credibility: expect.stringContaining('专利披露，无实测数据'), reviewed_by: null,
  });
  expect(find('sleeve')).toMatchObject({ kind: 'tolerance', value: 0.2, unit: 'mm', conditions: expect.stringContaining('UNKNOWN') });
  expect(find('leaf 会失效')).toMatchObject({ kind: 'failure_mode', severity: null, symptom_tags: ['leaf_sagging'], required_measure: expect.any(String), source_quotes: [{ text: SAG }, { text: SAG, measure: true }] });
  const around = find('不采用带锥度的销轴端部');
  expect(around).toMatchObject({ kind: 'design_around', conditions: expect.stringContaining('逐国判断'), credibility: expect.stringContaining('未经专利代理人审核'), source_quotes: [{ source: 'US90000001#1' }] });
  expect(around.literal_check).toMatch(/韩国的独立权利要求都没有要求.*欧洲、德国未拆解，不能判断/);
  expect(records().map((r) => r.kind).filter((k) => ['baseline', 'structure'].includes(k))).toEqual([]);
  expect(await held()).toEqual([]);
  const shown = await getJob(db, job.id);
  expect(shown).toMatchObject({ kind: 'knowledge', state: 'done', problem: null });
  expect(shown!.extraction!.conclusions).toHaveLength(records().length);
  expect([...new Set(shown!.logs.map((l) => l.step))]).toEqual(['knowledge', 'compare', 'review', 'publish']);
  const listed = await listKnowledge(db, {} as Parameters<typeof listKnowledge>[1]);
  expect(listed.find((k) => k.statement.startsWith('pin 的磨损'))).toMatchObject({ sourceChanged: false, quotes: [{ text: WEAR, language: 'en', link: { docId: 'US90000001', claimNo: null } }] });
  expect(listed.find((k) => k.statement === '不采用带锥度的销轴端部')).toMatchObject({ quotes: [{ link: { claimNo: 1 } }] });
  // 再提炼一次没有新的内容，不问模型，也不重复
  const [asked, before] = [model.asked.length, readFileSync(copy.path(FILE), 'utf8')];
  await extract();
  expect([model.asked.length, readFileSync(copy.path(FILE), 'utf8')]).toEqual([asked, before]);
});

describe('模型写错的', () => {
  it('引文、数值与原文不符的退回重写；一直改不对的进入待处理，合计写三次', async () => {
    model.spoil = (said, n) => (said.statement.startsWith('sleeve') ? { ...said, value: 0.3, statement: 'sleeve 的间隙取 0.3 mm' } : said.statement.startsWith('pin') ? { ...said, quotes: [{ text: n === 1 ? 'The pin wears because sand enters the hole.' : WEAR }] } : said);
    await extract();
    expect(find('pin 的磨损').source_quotes[0].text).toBe(WEAR);
    expect(find('sleeve')).toBeUndefined();
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('0.3 mm'), draft: { record: { kind: 'tolerance' }, quote: { text: GAP, language: 'en' } } }]);
    expect(model.count('split') + model.count('fix')).toBe(3);
  });

  it('改不出原来的引文时，不会因为写得像就放过', async () => {
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, quotes: [{ text: 'The pin wears because sand enters the hole.' }] } : said);
    await extract();
    expect(find('pin 的磨损')).toBeUndefined();
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('引文在说明书里找不到') }]);
  });

  it('原文没有写措施的失效模式不发布，进入待处理，不让模型补', async () => {
    describeIn('The cap breaks after long use.');
    await extract();
    expect(find('cap')).toBeUndefined();
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('原文没有写明对应措施'), draft: { record: { kind: 'failure_mode' } } }]);
    expect(model.count('fix')).toBe(0);
    // 由人补上措施后收录，仍带着引文，也随来源更新
    const [item] = await held();
    const { record } = item!.draft!;
    await review().editConclusion(item!.id, { statement: record.statement, conditions: record.conditions!, value: null, metric: '', unit: '', sources: record.sources!, requiredMeasure: '说明端盖的寿命' } as unknown as Parameters<ReturnType<typeof review>['editConclusion']>[1], by);
    noErrors();
    const adopted = async () => (await db.execute<any>(sql`select * from design_knowledge where statement like 'cap%'`)).rows[0];
    expect(await adopted()).toMatchObject({ source_quotes: [{ text: 'The cap breaks after long use.' }], source_changed: false });
    describeIn(`${WEAR}`);
    await publish();
    expect(await adopted()).toMatchObject({ source_changed: true });
  });

  it('没有登记的故障现象、设计基线都不通过', async () => {
    model.spoil = (said) => (said.kind === 'failure_mode' ? { ...said, symptoms: ['noise'] } : said.kind === 'tolerance' ? { ...said, kind: 'baseline' } : said);
    await extract();
    expect((await held()).map((h) => h.reason).join()).toMatch(/没有“baseline”这个类型[\s\S]*没有登记故障现象 noise|没有登记故障现象 noise[\s\S]*没有“baseline”这个类型/);
    expect(records().map((r) => r.kind)).not.toContain('baseline');
  });

  it('把别国的差异说成本国的、得出法律结论的，都退回，始终不对的进入待处理', async () => {
    model.around = (said, item, n) => (item['要件'] === '带锥度的销轴端部' ? { ...said, lacking: ['KR1020900000002#1'] } : item['要件'] === '销轴压入一片页板' && n === 1 ? { ...said, statement: '不压入页板，在韩国不侵权' } : said);
    await extract();
    expect(find('不采用带锥度的销轴端部')).toBeUndefined();
    expect(find('不采用销轴压入一片页板')).toBeDefined();
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('KR1020900000002#1 没有要求这个要件'), draft: { record: { kind: 'design_around' } } }]);
    expect(readFileSync(copy.path(FILE), 'utf8')).not.toMatch(/侵权|可以规避/);
  });

  it('复核不支持的带理由重写；漏答的不算通过', async () => {
    let n = 0;
    model.judge = (x) => (x['结论'].startsWith('pin') && ++n === 1 ? '原文没有这么说' : x['结论'].startsWith('sleeve') ? undefined : null);
    await extract();
    expect(find('pin 的磨损')).toBeDefined();
    expect(model.asked.find((a) => a.step === 'fix')!.prompt).toContain('原文没有这么说');
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('没有给出这一条的结果'), draft: { record: { metric: 'sleeve_gap' } } }]);
  });
});

describe('与已有的相同', () => {
  const add = (more: object = {}) => {
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => d.knowledge.push({ record_id: 'DK-DEMO-009', kind: 'mechanism', statement: 'pin 的磨损来自 dust enters the hole', sources: ['KR1020900000002#description'], conditions: 'UNKNOWN（原文没有写明适用条件）', credibility: '手工录入', reviewed_by: null, ...more }));
    return publish();
  };
  const existing = () => parse(readFileSync(copy.path(`${DOMAIN}/records/knowledge/basics.yaml`), 'utf8')).knowledge.at(-1);

  it('没有核对过的只补充出处，不另建一条；引文以后没有了就撤回', async () => {
    await add();
    await extract();
    expect(find('pin 的磨损')).toBeUndefined();
    expect(existing()).toMatchObject({ credibility: '手工录入', sources: ['KR1020900000002#description', 'US90000001#description'], source_quotes: [{ text: WEAR }] });
    noErrors();
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    expect(await update()).toMatchObject({ state: 'done' });
    expect((await held()).map((h) => h.reason)).toEqual([]);
    expect(existing()).toMatchObject({ sources: ['KR1020900000002#description'] });
    expect(existing().source_quotes).toBeUndefined();
    noErrors();
  });

  it('核对过的不改动，核对仍然有效', async () => {
    await add();
    await mark('DK-DEMO-009');
    const before = existing();
    const { job } = await extract();
    expect([existing(), find('pin 的磨损')]).toEqual([before, undefined]);
    expect((await getJob(db, job.id))!.extraction!.conclusions.find((x) => x.sameAs)).toMatchObject({ sameAs: 'DK-DEMO-009' });
  });

  it('核对过、没有动过的那条，引文以后没有了也不打扰人', async () => {
    await add();
    await mark('DK-DEMO-009');
    await extract();
    const before = existing();
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    await update();
    expect([existing(), await held()]).toEqual([before, []]);
  });

  it('补充出处以后又被人核对的，引文没有了进入待处理：以那条现在的内容为准；保持原样后不再提起', async () => {
    await add();
    await extract();
    await mark('DK-DEMO-009');
    const before = existing();
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    await update();
    const [item] = await held();
    expect(existing()).toEqual(before);
    expect(item).toMatchObject({ reason: expect.stringContaining('为 DK-DEMO-009 补充的引文'), draft: { replaces: 'DK-DEMO-009', record: { credibility: '手工录入', sources: ['KR1020900000002#description'] } } });
    expect(item!.draft!.record.source_quotes).toBeUndefined();
    await review().dropConclusion(item!.id, by);
    describeIn(`Door hinge. More words. ${GAP} ${SAG}`);
    await update();
    expect([existing(), (await held()).filter((h) => !h.action)]).toEqual([before, []]);
  });

  it('复核说意思相同、说法不同的，进入待处理，不擅自合并', async () => {
    await add({ statement: '灰尘使销轴磨损' });
    model.same = (x, prompt) => (x['结论'].startsWith('pin') && prompt.includes('DK-DEMO-009｜灰尘使销轴磨损') ? 'DK-DEMO-009' : '');
    await extract();
    expect(find('pin 的磨损')).toBeUndefined();
    expect(existing().sources).toEqual(['KR1020900000002#description']);
    const [item] = await held();
    expect(item!.reason).toContain('与 DK-DEMO-009 意思相同');
    await review().dropConclusion(item!.id, by);
    // 决定不收录的不再出现
    describeIn(`Door hinge. New words. ${WEAR} ${GAP} ${SAG}`);
    await update();
    expect((await held()).filter((h) => !h.action)).toEqual([]);
  });
});

describe('随来源更新', () => {
  const split = (id: string, terms: string[]) => copy.edit(`${FAMILY}/${id}.yaml`, (d) => {
    const { text } = JSON.parse(readFileSync(copy.path(`${FAMILY}/${id}.text.json`), 'utf8')).claims[0];
    delete d.split_problem;
    d.parse_state = 'elements_done';
    d.independent_claims = [{ claim_no: 1, elements: [{ id: 'X-C1-F1', source_clause_quote: text, feature: '铰链', structure_terms: terms }] }];
  });
  beforeEach(() => { split('EP90000003.1', ['two_leaves', 'pin_joins_leaves']); split('DE209000000004', ['two_leaves', 'pin_joins_leaves']); return publish(); });

  it('未取到原文的国家写不能判断；补到后显示来源已变，并自动更新，原来的核对作废', async () => {
    const [record, text] = [`${FAMILY}/EP90000003.1.yaml`, `${FAMILY}/EP90000003.1.text.json`].map((f) => ({ f, content: readFileSync(copy.path(f), 'utf8') }));
    copy.edit(record!.f, (d) => { Object.assign(d, { parse_state: 'not_fetched', total_claims_count: 0, independent_claim_numbers: [], independent_claims: [] }); delete d.raw_file; }).remove(text!.f);
    noErrors();
    await extract();
    const before = find('不采用带锥度的销轴端部');
    expect(before.literal_check).toContain('欧洲未取到原文，不能判断');
    await mark(before.record_id);
    copy.write(record!.f, record!.content).write(text!.f, text!.content);
    await publish();
    expect(await inDb(before.record_id)).toMatchObject({ source_changed: true });
    const [splits, arounds] = [model.count('split'), model.count('around')];
    expect(await update()).toMatchObject({ state: 'done' });
    // 只复核，不重写，也不重新读说明书
    expect([model.count('split'), model.count('around')]).toEqual([splits, arounds]);
    const after = find('不采用带锥度的销轴端部');
    expect(after).toMatchObject({ record_id: before.record_id, statement: before.statement, reviewed_by: null });
    expect(after.literal_check).toMatch(/欧洲、德国的独立权利要求都没有要求|韩国、欧洲、德国的独立权利要求都没有要求/);
    expect(await inDb(before.record_id)).toMatchObject({ source_changed: false, reviewed_by: null });
    expect(await update()).toBeUndefined();
  });

  it('所引的部分没有变时不重做，核对照旧；新增的内容只提炼新增的句子', async () => {
    await extract();
    const { record_id: id } = find('pin 的磨损');
    await mark(id);
    // 要件只改编号和译述
    copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.independent_claims[0].elements[1].feature = '换个说法'; });
    expect(await update()).toBeUndefined();
    const asked = model.asked.length;
    describeIn(`Door hinge. ${WEAR} ${GAP} The cup gap is 0.4 mm. ${SAG}`);
    await publish();
    expect((await inDb(id)).source_changed).toBe(false);
    expect(await update()).toMatchObject({ state: 'done' });
    expect(model.asked.slice(asked).map((a) => a.step)).toEqual(['split', 'review']);
    expect(model.asked[asked]!.prompt.split('要提炼的内容：\n')[1]!.split('\n\n后文')[0]!.trim()).toBe('The cup gap is 0.4 mm.');
    expect(find('cup')).toBeDefined();
    expect(find('pin 的磨损')).toMatchObject({ record_id: id, reviewed_by: '测试账号' });
    noErrors();
  });

  const REVISED = 'The pin wears because grit enters the hole.';
  /** 按新的原文改 */
  const revise = (said: Item) => (said.statement.startsWith('pin') && !said.statement.includes('grit') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: REVISED }] } : said);

  it('引文没有了的重新提炼，编号不变，原来的核对作废', async () => {
    await extract();
    const { record_id: id } = find('pin 的磨损');
    await mark(id);
    model.spoil = revise;
    describeIn(`Door hinge. ${REVISED} ${GAP} ${SAG}`);
    await publish();
    expect((await inDb(id)).source_changed).toBe(true);
    expect(await update()).toMatchObject({ state: 'done' });
    expect(records().filter((r) => r.statement.startsWith('pin'))).toMatchObject([{ record_id: id, source_quotes: [{ text: REVISED }], reviewed_by: null }]);
    expect((await inDb(id)).source_changed).toBe(false);
    noErrors();
  });

  it('人更正过的不覆盖：新的内容进入待处理，修改时就地换掉，不收录时保持原样', async () => {
    await extract();
    const { record_id: id } = find('pin 的磨损');
    await createReport(db, { targetId: id, description: '示例' } as Parameters<typeof createReport>[1], by);
    const [report] = (await db.execute<{ id: number }>(sql`select id from error_reports`)).rows;
    await correctKnowledge({ db, root: copy.root }, report!.id, { statement: '人改过的说法', conditions: find('pin 的磨损').conditions, note: '已核实', contentHash: hashOf(id) }, by);
    await publishChanges({ db, root: copy.root }, (await listChanges(db)).checksum, by);
    model.spoil = revise;
    describeIn(`Door hinge. ${REVISED} ${GAP} ${SAG}`);
    await publish();
    expect(await update()).toMatchObject({ state: 'done' });
    expect(records().find((r) => r.record_id === id).statement).toBe('人改过的说法');
    expect((await inDb(id)).source_changed).toBe(true);
    const open = async () => (await held()).filter((h) => !h.action);
    const own = (await open()).filter((h) => h.draft!.replaces === id);
    expect(own).toMatchObject([{ reason: expect.stringContaining('有人改过'), draft: { record: { statement: expect.stringContaining('grit') } } }]);
    const { record } = own[0]!.draft!;
    await review().editConclusion(own[0]!.id, { statement: record.statement, conditions: record.conditions!, value: null, metric: '', unit: '', sources: record.sources!, requiredMeasure: '' } as unknown as Parameters<ReturnType<typeof review>['editConclusion']>[1], by);
    expect(records().filter((r) => r.record_id === id)).toMatchObject([{ statement: record.statement, source_quotes: [{ text: REVISED }] }]);
    expect((await inDb(id)).source_changed).toBe(false);
    noErrors();
  });

  it('没有一条权利要求再要求这个要件：核对过的不删，标为来源已变并进入待处理；不收录则保持原样，不再提起', async () => {
    await extract();
    const { record_id: id } = find('不采用带锥度的销轴端部');
    await mark(id);
    copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.independent_claims[0].elements[1].structure_terms = ['pin_joins_leaves']; });
    await publish();
    const asked = model.asked.length;
    expect(await update()).toMatchObject({ state: 'done' });
    expect(model.asked.length).toBe(asked);
    expect(records().find((r) => r.record_id === id)).toMatchObject({ reviewed_by: '测试账号' });
    const [item] = (await held()).filter((h) => h.draft?.replaces === id);
    expect(item!.reason).toContain('不再支持这条结论');
    await review().dropConclusion(item!.id, by);
    expect(records().find((r) => r.record_id === id)).toBeDefined();
    describeIn(`Door hinge. More words. ${WEAR} ${GAP} ${SAG}`);
    await update();
    expect((await held()).filter((h) => !h.action)).toEqual([]);
  });

  it('标准用语变更后随之更新；候选用语不能得出缺少', async () => {
    await extract();
    copy.edit(`${DOMAIN}/domain_schema.yaml`, (d) => d.structure_terms.push({ id: 'odd_end', kind: '零件', name: '异形端部', key: true, candidate: true }));
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms.push('odd_end'); });
    expect(await update()).toMatchObject({ state: 'done' });
    expect(find('不采用带锥度的销轴端部').literal_check).toMatch(/韩国权利要求 1 用到的候选用语还没有确定含义，不能判断/);
  });

  it('从记录里删掉的不再写回去，编号也不给别的用', async () => {
    await extract();
    const { record_id: id } = records().at(-1);
    writeFileSync(copy.path(FILE), stringify({ knowledge: records().slice(0, -1) }));
    describeIn(`Door hinge. ${WEAR} ${GAP} The cup gap is 0.4 mm. ${SAG}`);
    await update();
    expect(records().map((r) => r.record_id)).not.toContain(id);
    expect(find('cup')).toBeDefined();
  });

  it('提炼期间来源又变了的不写旧结果，按新的重新核对', async () => {
    let changed = false;
    model.special = (step) => {
      if (step === 'review' && !changed) {
        changed = true;
        describeIn(`Door hinge. ${GAP} ${SAG}`);
      }
      return undefined;
    };
    await extract();
    expect([changed, find('pin 的磨损'), Boolean(find('sleeve'))]).toEqual([true, undefined, true]);
    noErrors();
  });
});

describe('任务', () => {
  it('拆解发布后自动排上提炼；没有设模型时专利照常发布，设好后单独重试', async () => {
    await db.execute(sql`truncate model_settings, model_steps cascade`);
    const [row] = await db.insert(c.modelSettings).values({ name: '乙', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-b' }).returning();
    await db.insert(c.modelSteps).values((['split', 'review', 'slots'] as const).map((step) => ({ step, modelId: row!.id })));
    await db.insert(c.dataSources).values({ name: '示例专利站', url: 'https://patents.example.test/', intervalSeconds: 5, retries: 0, state: 'enabled' });
    const splitting = options({ split: { secret: undefined, call: { fetch: new Model().fetch } } });
    const fetched = await fetchNow(splitting, 'US10000001B2', { domain: 'demo-hinge' });
    expect(fetched.state).toBe('done');
    const failed = await run();
    expect(failed).toMatchObject({ job: { kind: 'knowledge', request: 'FAM-US16000001' }, state: 'failed', problem: expect.stringContaining('“提炼设计知识”还没有设置大模型') });
    expect((await getJob(db, fetched.job.id))).toMatchObject({ state: 'done', knowledge: { id: failed.job.id, state: 'failed' } });
    // 不会自动一再重来
    expect(await update()).toBeUndefined();
    await db.insert(c.modelSteps).values((['knowledge', 'knowledge_review'] as const).map((step) => ({ step, modelId: row!.id })));
    await retryJob(db, failed.job.id);
    expect(await run()).toMatchObject({ job: { id: failed.job.id }, state: 'done' });
  });

  it('以前入库的家族不自动提炼', async () => {
    expect(await update()).toBeUndefined();
    expect(await db.$count(c.ingestJobs)).toBe(0);
  });

  it('中途断开后接着做：做过的不重做，不重复，也不丢', async () => {
    const filler = Array.from({ length: 260 }, (_, i) => `Remark ${i} about hinges in doors.`).join(' ');
    describeIn(`${WEAR} ${filler} ${GAP} ${filler} ${SAG}`);
    let n = 0;
    model.special = (step) => (step === 'split' && ++n > 1 ? failWith(500) : undefined);
    await requestExtraction(db, FAM);
    const { job, state } = await run();
    expect(state).toBe('failed');
    expect(records()).toEqual([]);
    const first = model.asked[0]!.prompt;
    model.asked = [];
    model.special = (step) => (step === 'review' ? failWith(500) : undefined);
    await retryJob(db, job.id);
    expect(await run()).toMatchObject({ state: 'failed' });
    expect(model.asked.some((a) => a.prompt === first)).toBe(false);
    model.asked = [];
    model.special = undefined;
    await retryJob(db, job.id);
    expect(await run()).toMatchObject({ state: 'done' });
    expect([model.count('split'), model.count('around')]).toEqual([0, 0]);
    const statements = records().map((r) => r.statement);
    expect(statements).toHaveLength(new Set(statements).size);
    expect(['pin 的磨损', 'sleeve', 'leaf', '不采用'].every((x) => find(x))).toBe(true);
    // 正在提炼时不能重复开始
    await requestExtraction(db, FAM);
    await db.update(c.ingestJobs).set({ state: 'running' }).where(eq(c.ingestJobs.state, 'queued'));
    expect(await requestExtraction(db, FAM)).toBe(false);
  });

  it('始终处理不了的一段跳过并注明，其余照常；点名重做时再试', async () => {
    const filler = Array.from({ length: 260 }, (_, i) => `Remark ${i} about hinges in doors.`).join(' ');
    describeIn(`${WEAR} ${filler} ${GAP}`);
    model.special = (step, prompt) => (step === 'split' && prompt.includes(`\n${WEAR}`) ? failWith(400) : undefined);
    const { problem } = await extract();
    expect(problem).toMatch(/说明书有 \d+ 段没有提炼/);
    expect([find('pin 的磨损'), Boolean(find('sleeve'))]).toEqual([undefined, true]);
    model.special = undefined;
    expect((await extract()).problem).toBeUndefined();
    expect(find('pin 的磨损')).toBeDefined();
  });
});

it('失效模式审定前没有严重度、标为未审定，且不影响部位和专利的判定；审定后随来源更新作废', async () => {
  const judged = async () => { const { families, structures } = await findBySymptom(db, { symptom: 'leaf_sagging', countries: ['US'], on: '2026-12-20' }); return recordHash([families, structures]); };
  const modes = async () => (await findBySymptom(db, { symptom: 'leaf_sagging', countries: ['US'], on: '2026-12-20' })).failureModes;
  const before = await judged();
  await extract();
  const { record_id: id } = find('leaf 会失效');
  expect(await judged()).toBe(before);
  expect((await modes()).find((k) => k.recordId === id)).toMatchObject({ severity: null, reviewedBy: null });
  await expect(mark(id)).rejects.toThrow('须由研发负责人审定');
  await approveKnowledge({ db, root: copy.root }, id, { version: hashOf(id), severity: '高' } as Parameters<typeof approveKnowledge>[2], by);
  await publishChanges({ db, root: copy.root }, (await listChanges(db)).checksum, by);
  expect(await judged()).toBe(before);
  expect((await modes()).find((k) => k.recordId === id)).toMatchObject({ severity: '高', reviewedBy: '测试账号' });
  // 别处更新不影响审定
  describeIn(`Door hinge. New words. ${WEAR} ${GAP} ${SAG}`);
  expect(await update()).toMatchObject({ state: 'done' });
  expect(find('leaf 会失效')).toMatchObject({ severity: '高', reviewed_by: '测试账号' });
  const moved = 'The leaf sags unless the pin is riveted in.';
  model.spoil = (said) => (said.statement.startsWith('leaf') ? { ...said, required_measure: '须铆接销轴', measure_quote: [{ text: moved }], quotes: [{ text: moved }] } : said);
  describeIn(`Door hinge. ${WEAR} ${GAP} ${moved}`);
  await update();
  expect(find('leaf 会失效')).toMatchObject({ record_id: id, severity: null, reviewed_by: null });
});
