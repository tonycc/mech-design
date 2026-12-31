import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { eq, isNotNull, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { collectionSchema as c, conclusionVersion, connect, createReport, type Db, findBySymptom, getJob, hasPgroonga, listChanges, listKnowledge, migrateAll, requestExtraction, retryJob } from '@mech-design/server';
import { type ConclusionDraft, recordHash } from '@mech-design/shared';
import { checkLibrary, correctKnowledge, fetchNow, type JobOptions, knowledgeHash, publishChanges, readLibrary, reviewer, runBackground, runNext } from '@mech-design/wiki-compiler';
import { failWith, reply } from '../document-model.ts';
import { type Item, KnowledgeModel } from '../knowledge-model.ts';
import { signKnowledge } from '../signed.ts';
import { Copy, DOMAIN, FAMILY, wikiBody } from '../library.ts';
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
  copy = new Copy(db);
  model = new KnowledgeModel();
  describeIn(`Door hinge. ${WEAR} ${GAP} ${SAG}`);
  // 另两件拆不成，不等它们
  for (const id of ['EP90000003.1', 'DE209000000004']) copy.edit(`${FAMILY}/${id}.yaml`, (d) => { d.split_problem = '示例'; });
  await publish();
  await useModels();
});
afterEach(() => copy.dispose());

/** 直接改过文件以后，存进数据库 */
const publish = () => copy.save();
const describeIn = (text: string) => copy.edit(`${FAMILY}/US90000001.text.json`, (d) => { d.description = text; });
async function useModels() {
  const [row] = await db.insert(c.modelSettings).values({ name: '甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' }).returning();
  await db.insert(c.modelSteps).values((['knowledge', 'knowledge_review'] as const).map((step) => ({ step, modelId: row!.id })));
}
const options = (more: Partial<JobOptions> = {}): JobOptions => ({ db, root: copy.root, tools: { fetch: new Site(sampleApps()).fetch, sleep: async () => {} }, split: { secret: undefined, call: { fetch: model.fetch } }, ...more });
const run = async () => (await runNext(options()))!;
async function extract(familyId = FAM) {
  expect(await requestExtraction(db, familyId)).toBe(true);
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
/** 页面上看到的那一版 */
const versionOf = (item: { reason: string | null; draft: ConclusionDraft | null }) => conclusionVersion(item.reason!, item.draft!);
const review = () => reviewer({ db, root: copy.root, runsJobs: true });
const hashOf = (id: string) => { const l = copy.library(); return knowledgeHash(l, l.knowledge.find((k) => k.record.record_id === id)!.record); };
const inDb = async (id: string) => (await db.execute<any>(sql`select * from design_knowledge where record_id = ${id}`)).rows[0];
const mark = (id: string) => signKnowledge(copy, id, by);
const noErrors = () => expect(checkLibrary(copy.library()).filter((i) => i.level === 'error')).toEqual([]);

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
  // 页面据此写明公开号，并链接到说明书或那一条权利要求
  const from = (kind: string) => shown!.extraction!.conclusions.filter((x) => x.recordId && records().find((r) => r.record_id === x.recordId)?.kind === kind);
  for (const x of from('failure_mode')) expect(x).toMatchObject({ sources: ['US90000001#description'], quotes: [{ where: 'description' }, { where: 'description' }] });
  expect(from('design_around')[0]!.quotes[0]).toMatchObject({ where: 'US90000001#1' });
  for (const x of from('design_around')) for (const q of x.quotes) expect(x.sources).toContain(q.where);
  // 抓取这件专利的任务里也列出来；只补标部位的不列
  const [fetchJob, labelJob] = await db.insert(c.ingestJobs).values((['fetch', 'label'] as const).map((kind) => ({ kind, request: FAM, familyId: FAM, state: 'done' as const, step: 'publish' as const }))).returning();
  expect((await getJob(db, fetchJob!.id))!.extraction).toEqual(shown!.extraction);
  expect((await getJob(db, labelJob!.id))!.extraction).toBeNull();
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

  it('结论带着附图标号的退回重写，去掉后发布；一直不去掉的进入待处理', async () => {
    const LABELLED = 'The pin 12 wears because dust enters the hole.';
    const labelled = (keep: boolean) => (said: Item, n: number): Item => (said.statement.startsWith('sleeve') ? said : said.kind === 'mechanism' ? { ...said, statement: n > 1 && !keep ? '灰尘使销磨损' : '灰尘使销12磨损' } : said);
    model.special = (step) => (step === 'split' ? reply({ conclusions: [{ kind: 'mechanism', statement: '灰尘使销12磨损', conditions: '', quotes: [{ text: LABELLED }] }] }) : undefined);
    describeIn(`Door hinge. ${LABELLED} The pin 12 is round.`);
    model.spoil = (said, n) => labelled(false)(said, n + 1);
    await extract();
    expect(find('灰尘使销磨损')).toMatchObject({ source_quotes: [{ text: LABELLED }] });
    expect(await held()).toEqual([]);
    expect(model.asked.find((a) => a.step === 'fix')!.prompt).toContain('像是附图标号');
    await db.execute(sql`truncate extracted_conclusions, knowledge_extractions restart identity cascade`);
    copy.remove(FILE);
    await publish();
    model.spoil = labelled(true);
    await extract();
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('像是附图标号') }]);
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
    await review().editConclusion(item!.id, { version: versionOf(item!), statement: record.statement, conditions: record.conditions!, value: null, metric: '', unit: '', sources: record.sources!, requiredMeasure: '说明端盖的寿命' } as unknown as Parameters<ReturnType<typeof review>['editConclusion']>[1], by);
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

  it('复核规避参考时看不到程序算的各国结果，免得把它当成结论写的', async () => {
    await extract();
    const asked = model.asked.filter((a) => a.step === 'review' && a.prompt.includes('不采用带锥度的销轴端部'));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toContain('所引的原文');
    expect(asked[0]!.prompt.split('要复核的结论：')[1]).not.toMatch(/各国结果|缺少该技术特征|不能判断|韩国/);
    expect(find('不采用带锥度的销轴端部').literal_check).toContain('韩国');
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

describe('与同族其他国家的原文对照', () => {
  const KOREAN = '도어 힌지. 상기 슬리브의 간극은 0.02 mm이다. 상기 핀은 먼지로 마모된다.';
  const says = (statement: string, given: Item) => { model.other = (x, country) => (country === 'KR' && x['结论'].startsWith(statement) ? given : undefined); };
  beforeEach(async () => {
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = KOREAN; });
    await publish();
  });

  it('数值不同的不发布，进入待处理并列出各国原文；其余照常发布', async () => {
    says('sleeve', { quotes: ['상기 슬리브의 간극은 0.02 mm이다.'], result: 'different', problem: '美国写 0.2 mm，韩国写 0.02 mm' });
    const { job } = await extract();
    expect(find('sleeve')).toBeUndefined();
    expect(find('pin 的磨损')).toBeDefined();
    expect(await held()).toMatchObject([{ reason: '与韩国的原文不一致', draft: { record: { sources: ['US90000001#description'] } } }]);
    const [item] = await held();
    expect(item!.draft!.versions!.others).toContainEqual(expect.objectContaining({ country: 'KR', source: 'KR1020900000002#description', quotes: ['상기 슬리브의 간극은 0.02 mm이다.'], result: 'different', problem: '美国写 0.2 mm，韩国写 0.02 mm' }));
    expect(item!.draft!.versions!.others).toContainEqual(expect.objectContaining({ country: 'EP', result: 'absent' }));
    expect((await getJob(db, job.id))!.logs.map((l) => l.message).join()).toContain('韩国写 0.02 mm');
    // 不让模型替人决定，也不再重复问
    expect(model.count('fix')).toBe(0);
    const asked = model.asked.length;
    await extract();
    expect(model.asked.length).toBe(asked);
  });

  it('改以另一国为准：引文和校验值换成那一国的，来源没有变时不再提起', async () => {
    says('sleeve', { quotes: ['상기 슬리브의 간극은 0.02 mm이다.'], result: 'different', problem: '不同' });
    await extract();
    const [item] = await held();
    // 只换国家、不改数值的不收
    await expect(review().editConclusion(item!.id, { version: versionOf(item!), statement: 'sleeve 的间隙取 0.2 mm', conditions: '按韩国文本', metric: 'sleeve_gap', value: 0.2, unit: 'mm', sources: ['KR1020900000002#description'], requiredMeasure: undefined }, by)).rejects.toThrow('韩国的原文里没有 0.2 mm，写的是 0.02 mm');
    const edit = { version: versionOf(item!), statement: 'sleeve 的间隙取 0.02 mm', conditions: '按韩国文本', metric: 'sleeve_gap', value: 0.02, unit: 'mm', sources: ['KR1020900000002#description'], requiredMeasure: undefined };
    await review().editConclusion(item!.id, edit, by);
    noErrors();
    const sleeve = () => copy.library().knowledge.filter((k) => k.record.statement.startsWith('sleeve')).map((k) => k.record);
    const { record_id: id } = sleeve()[0]!;
    expect(sleeve()[0]).toMatchObject({ value: 0.02, sources: ['KR1020900000002#description'], source_quotes: [{ source: 'KR1020900000002#description', text: '상기 슬리브의 간극은 0.02 mm이다.' }], source_basis: { texts: { 'KR1020900000002#description': expect.any(String) } } });
    expect((await inDb(id)).source_changed).toBe(false);
    await extract();
    expect(sleeve()).toMatchObject([{ record_id: id, value: 0.02 }]);
    expect((await held()).filter((r) => !r.action)).toEqual([]);
    // 以后那一国的这句话变了，由人再定
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = KOREAN.replace('0.02', '0.03'); });
    await publish();
    expect((await inDb(id)).source_changed).toBe(true);
    expect(await update()).toMatchObject({ state: 'done' });
    expect((await held()).filter((r) => !r.action)).toMatchObject([{ reason: expect.stringContaining('来源已变'), draft: { replaces: id, record: { sources: ['KR1020900000002#description'] } } }]);
    // 恢复原样的自动关闭
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = KOREAN; });
    await publish();
    expect(await update()).toMatchObject({ state: 'done' });
    expect((await held()).filter((r) => !r.action)).toEqual([]);
    expect(sleeve()).toMatchObject([{ record_id: id, value: 0.02 }]);
  });

  it('模型说一致，数值却不同的，程序也拦下', async () => {
    says('sleeve', { quotes: ['상기 슬리브의 간극은 0.02 mm이다.'], result: 'same' });
    await extract();
    expect(find('sleeve')).toBeUndefined();
    expect((await held())[0]!.draft!.versions!.others).toContainEqual(expect.objectContaining({ country: 'KR', problem: expect.stringContaining('0.02 mm') }));
  });

  it('失效模式的对应措施也对照', async () => {
    model.other = (x, country) => (country === 'KR' && x['对应措施'] ? { quotes: ['상기 핀은 먼지로 마모된다.'], result: 'different', problem: '措施不同' } : undefined);
    await extract();
    expect(find('leaf 会失效')).toBeUndefined();
    expect(await held()).toMatchObject([{ reason: '与韩国的原文不一致', draft: { record: { required_measure: expect.any(String) } } }]);
  });

  it('一国没有给出结果，另一国已查出的不同仍列出来', async () => {
    model.other = (x, country) => (!x['结论'].startsWith('sleeve') ? undefined : country === 'KR' ? { quotes: ['상기 슬리브의 간극은 0.02 mm이다.'], result: 'different', problem: '不同' } : country === 'EP' ? { quotes: ['not there'], result: 'same' } : undefined);
    await extract();
    const [item] = await held();
    expect(item!.reason).toMatch(/与韩国的原文不一致；没有与欧洲的原文对照/);
    expect(item!.draft!.versions!.others).toContainEqual(expect.objectContaining({ country: 'KR', result: 'different' }));
  });

  it('复核时失败过的次数不算到对照上：对照第一次出错只停下，不放弃', async () => {
    const stop = async (step: string) => {
      model.special = (s) => (s === step ? failWith(500) : undefined);
      const failed = await run();
      expect(failed).toMatchObject({ state: 'failed' });
      await retryJob(db, failed.job.id);
    };
    expect(await requestExtraction(db, FAM)).toBe(true);
    await stop('review');
    await stop('review');
    await stop('versions');
    model.special = undefined;
    expect(await run()).toMatchObject({ state: 'done' });
    expect(await held()).toEqual([]);
    expect(find('sleeve')).toBeDefined();
  });

  it('摘抄的不是该国原文，问两次仍不对的不发布', async () => {
    let asked = 0;
    model.other = (x, country) => {
      if (country !== 'KR' || !x['结论'].startsWith('sleeve')) return undefined;
      asked++;
      return { quotes: ['이 문장은 없다'], result: 'same' };
    };
    await extract();
    expect(find('sleeve')).toBeUndefined();
    expect(await held()).toMatchObject([{ reason: '没有与韩国的原文对照：模型没有给出能用的结果' }]);
    expect(asked).toBe(2);
  });

  it('别国没有写到的照常发布，并在日志里写明；没有原文的国家也写明', async () => {
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = ''; });
    await publish();
    const { job } = await extract();
    expect(await held()).toEqual([]);
    const logs = (await getJob(db, job.id))!.logs.map((l) => l.message).join();
    expect(logs).toMatch(/韩国没有说明书原文，没有对照/);
    expect(logs).toMatch(/3 条在其他国家的原文里没有找到对应的内容/);
  });

  it('对照时中途断开的，重试接着做，复核过的不再复核；没有对照完的不发布', async () => {
    model.special = (step) => (step === 'versions' ? failWith(500) : undefined);
    expect(await requestExtraction(db, FAM)).toBe(true);
    const failed = await run();
    expect(failed).toMatchObject({ state: 'failed' });
    expect(records()).toEqual([]);
    const reviewed = model.count('review');
    model.special = undefined;
    await retryJob(db, failed.job.id);
    expect(await run()).toMatchObject({ state: 'done' });
    expect(model.count('review')).toBe(reviewed);
    expect(find('sleeve')).toBeDefined();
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
    expect([existing(), find('pin 的磨损')]).toEqual([{ ...before, related_records: [], symptom_tags: [] }, undefined]);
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
    await review().dropConclusion(item!.id, versionOf(item!), by);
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
    await review().dropConclusion(item!.id, versionOf(item!), by);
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
    expect(model.asked.slice(asked).map((a) => a.step)).toEqual(['split', 'review', 'versions', 'versions']);
    expect(model.asked[asked]!.prompt.split('要提炼的内容：\n')[1]!.split('\n\n后文')[0]!.trim()).toBe('The cup gap is 0.4 mm.');
    expect(find('cup')).toBeDefined();
    expect(find('pin 的磨损')).toMatchObject({ record_id: id, reviewed_by: '测试账号' });
    noErrors();
  });

  const REVISED = 'The pin wears because grit enters the hole.';
  /** 按新的原文改 */
  const revise = (said: Item) => (/^pin|^人改过/.test(said.statement) && !said.statement.includes('grit') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: REVISED }] } : said);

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
    await review().editConclusion(own[0]!.id, { version: versionOf(own[0]!), statement: record.statement, conditions: record.conditions!, value: null, metric: '', unit: '', sources: record.sources!, requiredMeasure: '' } as unknown as Parameters<ReturnType<typeof review>['editConclusion']>[1], by);
    expect(records().filter((r) => r.record_id === id)).toMatchObject([{ statement: record.statement, source_quotes: [{ text: REVISED }] }]);
    expect((await inDb(id)).source_changed).toBe(false);
    noErrors();
  });

  describe('进入待处理以后，已发布的那一条又有人动过', () => {
    /** 人改过的一条来源变了，等人决定 */
    async function asked() {
      await extract();
      const { record_id: id } = find('pin 的磨损');
      copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).statement = '人改过的说法'; });
      await publish();
      model.spoil = revise;
      describeIn(`Door hinge. ${REVISED} ${GAP} ${SAG}`);
      await publish();
      await update();
      const [item] = (await held()).filter((h) => h.draft?.replaces === id);
      const { record } = item!.draft!;
      const now = () => records().find((r) => r.record_id === id);
      const save = (statement = record.statement) => review().editConclusion(item!.id, { version: versionOf(item!), statement, conditions: record.conditions!, value: null, metric: undefined, unit: undefined, sources: record.sources!, requiredMeasure: undefined }, by);
      return { id, item: item!, now, save, statement: record.statement };
    }

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['核对过', (id) => mark(id)],
      ['更正并发布过', async (id) => {
        await createReport(db, { targetId: id, description: '示例' } as Parameters<typeof createReport>[1], by);
        const [report] = (await db.execute<{ id: number }>(sql`select id from error_reports`)).rows;
        await correctKnowledge({ db, root: copy.root }, report!.id, { statement: '后来更正的说法', conditions: find('人改过').conditions, note: '已核实', contentHash: hashOf(id) }, by);
        await publishChanges({ db, root: copy.root }, (await listChanges(db)).checksum, by);
      }],
      ['直接改过文件', async (id) => { copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).statement = '后来又改的说法'; }); }],
    ])('%s的不能换掉，内容和核对都不丢；选“保持原样”能关掉', async (_, touch) => {
      const { id, item, now, save } = await asked();
      await touch(id);
      const before = now();
      await expect(save()).rejects.toThrow(`${id} 在这之后改过，请先查看现在的内容`);
      expect(now()).toEqual(before);
      // 直接改过文件的，页面上看到的也是现在的内容
      expect((await inDb(id)).statement).toBe(before.statement);
      await review().dropConclusion(item.id, versionOf(item), by);
      expect(now()).toEqual(before);
      expect((await held()).find((h) => h.id === item.id)!.action).toBe('dropped');
    });

    it('写好以后中断的可以再保存一次；其间核对过的不行', async () => {
      const { id, item, now, save, statement } = await asked();
      await save();
      const reopen = () => db.update(c.reviewItems).set({ action: null, handledBy: null, handledOn: null }).where(eq(c.reviewItems.id, item.id));
      await reopen();
      await save();
      expect(now()).toMatchObject({ statement, reviewed_by: null });
      await reopen();
      await mark(id);
      await expect(save()).rejects.toThrow('在这之后改过');
      expect(now()).toMatchObject({ reviewed_by: '测试账号' });
    });

    it('同一次里先撤回了一处引文、又进入待处理的，没有人动过，可以保存', async () => {
      await extract();
      const { record_id: id } = find('pin 的磨损');
      const statement = 'bolt 的磨损来自 rust enters the hole';
      copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).statement = statement; });
      await publish();
      describeIn(`Door hinge. ${WEAR} The bolt wears because rust enters the hole. ${GAP} ${SAG}`);
      await update();
      expect(find('bolt').source_quotes).toHaveLength(2);
      describeIn(`Door hinge. ${GAP} ${SAG}`);
      await update();
      expect(find('bolt').source_quotes).toHaveLength(1);
      const [item] = (await held()).filter((h) => h.draft?.replaces === id);
      const { record } = item!.draft!;
      await review().editConclusion(item!.id, { version: versionOf(item!), statement: '改过的说法', conditions: record.conditions!, value: null, metric: undefined, unit: undefined, sources: ['US90000001#1'], requiredMeasure: undefined }, by);
      expect(records().find((r) => r.record_id === id)).toMatchObject({ statement: '改过的说法' });
    });

    it('列出时就已核对的可以换掉，换掉以后不留核对人', async () => {
      await extract();
      const { record_id: id } = find('不采用带锥度的销轴端部');
      await mark(id);
      copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.independent_claims[0].elements[1].structure_terms = ['pin_joins_leaves']; });
      await publish();
      await update();
      const [item] = (await held()).filter((h) => h.draft?.replaces === id);
      const { record } = item!.draft!;
      await review().editConclusion(item!.id, { version: versionOf(item!), statement: '改过的说法', conditions: record.conditions!, value: null, metric: undefined, unit: undefined, sources: record.sources!, requiredMeasure: undefined }, by);
      expect(records().find((r) => r.record_id === id)).toMatchObject({ statement: '改过的说法', reviewed_by: null });
    });
  });

  it('待处理的草稿在人看的时候换成了新的：旧页面上的修改和不收录都拒绝，刷新后才能处理', async () => {
    await extract();
    const { record_id: id } = find('pin 的磨损');
    copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).statement = '人改过的说法'; });
    model.spoil = revise;
    describeIn(`Door hinge. ${REVISED} ${GAP} ${SAG}`);
    await update();
    const [seen] = await held();
    const { record } = seen!.draft!;
    const edit = { version: versionOf(seen!), statement: record.statement, conditions: record.conditions!, value: null, metric: undefined, unit: undefined, sources: record.sources!, requiredMeasure: undefined };
    const rust = 'The pin wears because rust enters the hole.';
    model.spoil = (said) => (/^pin|^人改过/.test(said.statement) ? { ...said, statement: 'pin 的磨损来自 rust', quotes: [{ text: rust }] } : said);
    describeIn(`Door hinge. ${rust} ${GAP} ${SAG}`);
    await update();
    const [now, ...others] = await held();
    expect([now!.id, others, now!.draft!.record.statement]).toEqual([seen!.id, [], 'pin 的磨损来自 rust']);
    await expect(review().editConclusion(seen!.id, edit, by)).rejects.toThrow('请刷新页面');
    await expect(review().dropConclusion(seen!.id, edit.version, by)).rejects.toThrow('请刷新页面');
    expect(records().find((r) => r.record_id === id).statement).toBe('人改过的说法');
    expect((await held())[0]!.action).toBeNull();
    await review().editConclusion(now!.id, { ...edit, version: versionOf(now!), statement: 'pin 的磨损来自 rust' }, by);
    expect(records().find((r) => r.record_id === id)).toMatchObject({ statement: 'pin 的磨损来自 rust', source_quotes: [{ text: rust }] });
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
    await review().dropConclusion(item!.id, versionOf(item!), by);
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

describe('两个家族说法相同', () => {
  const TWO = 'FAM-TWO';
  const DIR = `${DOMAIN}/records/patents/${TWO}`;
  const FILE2 = `${DOMAIN}/records/knowledge/${TWO}-extracted.yaml`;
  const describe2 = (text: string) => copy.edit(`${DIR}/US80000001.text.json`, (d) => { d.description = text; });
  const [A, B] = ['US90000001#description', 'US80000001#description'];
  const pin = () => find('pin 的磨损');
  /** 只有一件美国专利、内容与第一个家族相同的另一个家族 */
  beforeEach(() => {
    mkdirSync(copy.path(DIR));
    const swap = (file: string) => readFileSync(copy.path(`${FAMILY}/${file}`), 'utf8').replaceAll('US90000001', 'US80000001').replaceAll('US20900000001A1', 'US20800000001A1').replaceAll('US9000001B2', 'US8000001B2').replaceAll(FAM, TWO);
    copy.write(`${DIR}/US80000001.yaml`, swap('US90000001.yaml')).write(`${DIR}/US80000001.text.json`, swap('US90000001.text.json'));
    copy.write(`${DIR}/family.yaml`, swap('family.yaml')).edit(`${DIR}/family.yaml`, (d) => { d.members = ['US80000001']; });
    describe2(`Strap hinge. ${WEAR}`);
    noErrors();
    return publish();
  });

  it('规避参考各写各的，不当作重复；给复核看的已有结论里也没有别的家族的', async () => {
    await extract();
    model.asked = [];
    await extract(TWO);
    const own = parse(readFileSync(copy.path(FILE2), 'utf8')).knowledge.filter((r: Item) => r.kind === 'design_around');
    const first = records().filter((r) => r.kind === 'design_around');
    expect(own.map((r: Item) => r.statement).sort()).toEqual(first.map((r) => r.statement).sort());
    for (const r of own) expect([r.source_basis.comparison.family_id, r.sources.every((x: string) => x.startsWith('US80000001#'))]).toEqual([TWO, true]);
    const asked = model.asked.filter((a) => a.step === 'review').map((a) => a.prompt).join('\n');
    for (const r of first) expect(asked).not.toContain(r.record_id);
    expect(await held()).toEqual([]);
    noErrors();
  });

  it('采集库重建后，已有的规避参考按家族和用语认出，不另建；内容变了的交给人', async () => {
    await extract();
    const before = readFileSync(copy.path(FILE), 'utf8');
    await db.execute(sql`truncate extracted_conclusions, knowledge_extractions cascade`);
    model.around = (said) => ({ ...said, statement: `${said.statement}，换个说法` });
    await extract();
    expect(readFileSync(copy.path(FILE), 'utf8').match(/design_around/g)).toEqual(before.match(/design_around/g));
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms.push('tapered_pin_end'); });
    await update();
    expect((await held()).map((h) => h.draft!.replaces)).toEqual([find('不采用带锥度的销轴端部').record_id]);
  });

  it('程序补充和撤回出处不算人改过：来源更新后自动更新，另一家族的来源和引文都留着', async () => {
    await extract();
    await extract(TWO);
    expect(pin()).toMatchObject({ sources: [A, B], source_quotes: [{ source: A, text: WEAR }, { source: B, text: WEAR }] });
    const { record_id: id } = pin();
    // 说法不变，只是换了一句原文
    const moved = 'The pin wears because dust enters the hole over time.';
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 dust enters the hole', quotes: [{ text: moved }] } : said);
    describeIn(`Door hinge. ${moved} ${GAP} ${SAG}`);
    expect(await update()).toMatchObject({ state: 'done' });
    expect(pin()).toMatchObject({ record_id: id, sources: [A, B], source_quotes: [{ source: A, text: moved }, { source: B, text: WEAR }] });
    expect((await inDb(id)).source_changed).toBe(false);
    // 另一家族的引文没有了，只撤回它的
    describe2('Strap hinge.');
    expect(await update()).toMatchObject({ state: 'done' });
    expect(pin()).toMatchObject({ sources: [A], source_quotes: [{ source: A, text: moved }] });
    expect(Object.keys(pin().source_basis.texts)).toEqual([A]);
    // 撤回以后仍能自动更新；说法变了也照常
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: 'The pin wears because grit enters the hole.' }] } : said);
    describeIn(`Door hinge. The pin wears because grit enters the hole. ${GAP} ${SAG}`);
    await update();
    expect(pin()).toMatchObject({ record_id: id, statement: 'pin 的磨损来自 grit', sources: [A] });
    expect(await held()).toEqual([]);
    noErrors();
  });

  it('说法变了而另一家族仍支持原来说法的，交给人决定，草稿里两边的出处都在', async () => {
    await extract();
    await extract(TWO);
    const { record_id: id } = pin();
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: 'The pin wears because grit enters the hole.' }] } : said);
    describeIn(`Door hinge. The pin wears because grit enters the hole. ${GAP} ${SAG}`);
    await update();
    expect(pin().statement).toContain('dust');
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('另有别的来源支持原来的说法'), draft: { replaces: id, record: { sources: [A, B], source_quotes: [{ source: A }, { source: B, text: WEAR }] } } }]);
  });

  describe('进入待处理以后，程序撤回了另一家族的出处', () => {
    async function asked() {
      await extract();
      await extract(TWO);
      const { record_id: id } = pin();
      model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: 'The pin wears because grit enters the hole.' }] } : said);
      describeIn(`Door hinge. The pin wears because grit enters the hole. ${GAP} ${SAG}`);
      await update();
      const current = async () => (await held()).find((h) => h.draft!.replaces === id)!;
      const save = async () => {
        const item = await current();
        const { record } = item.draft!;
        await review().editConclusion(item.id, { version: versionOf(item), statement: record.statement, conditions: record.conditions!, value: null, metric: undefined, unit: undefined, sources: record.sources!, requiredMeasure: undefined }, by);
      };
      return { id, current, save };
    }

    it('不算有人动过：草稿里一并去掉那处出处，仍可以换掉', async () => {
      const { id, current, save } = await asked();
      describe2('Strap hinge.');
      await update();
      expect(pin()).toMatchObject({ sources: [A], source_quotes: [{ source: A, text: WEAR }] });
      expect((await current()).draft!.record).toMatchObject({ statement: 'pin 的磨损来自 grit', sources: [A], source_quotes: [{ source: A }], source_basis: { texts: { [A]: expect.any(String) } } });
      expect(Object.keys((await current()).draft!.record.source_basis!.texts!)).toEqual([A]);
      await save();
      expect(pin()).toMatchObject({ record_id: id, statement: 'pin 的磨损来自 grit', sources: [A] });
      noErrors();
    });

    it('撤回以前人已经改过的，仍不能换掉', async () => {
      const { id, save } = await asked();
      copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).credibility = '人写的说明'; });
      await publish();
      describe2('Strap hinge.');
      await update();
      await expect(save()).rejects.toThrow('在这之后改过');
      expect(pin()).toMatchObject({ credibility: '人写的说明', statement: expect.stringContaining('dust') });
    });
  });

  it('人改过的，补充出处后仍算人改过：来源更新时不覆盖，草稿里另一家族的出处也在', async () => {
    await extract();
    const { record_id: id } = pin();
    // 人只改了可信度，说法仍与另一家族的相同
    copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).credibility = '人写的说明'; });
    await publish();
    await extract(TWO);
    expect(pin()).toMatchObject({ credibility: '人写的说明', sources: [A, B] });
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: 'The pin wears because grit enters the hole.' }] } : said);
    describeIn(`Door hinge. The pin wears because grit enters the hole. ${GAP} ${SAG}`);
    await update();
    expect(pin()).toMatchObject({ credibility: '人写的说明', sources: [A, B] });
    expect(await held()).toMatchObject([{ reason: expect.stringContaining('有人改过'), draft: { replaces: id, record: { sources: [A, B] } } }]);
    noErrors();
  });

  it('人原来就写了的来源，撤回引文时保留；原文恢复后不问模型，自动补回', async () => {
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => d.knowledge.push({ record_id: 'DK-DEMO-009', kind: 'mechanism', statement: 'pin 的磨损来自 dust enters the hole', sources: [A, 'KR1020900000002#description'], conditions: 'UNKNOWN（原文没有写明适用条件）', credibility: '手工录入', reviewed_by: null }));
    await publish();
    const mine = () => parse(readFileSync(copy.path(`${DOMAIN}/records/knowledge/basics.yaml`), 'utf8')).knowledge.at(-1);
    const before = mine();
    await extract();
    await extract(TWO);
    const full = mine();
    expect(full).toMatchObject({ sources: [A, 'KR1020900000002#description', B], source_quotes: [{ source: A }, { source: B }] });
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    describe2('Strap hinge.');
    await update();
    await runNext(options());
    expect(mine()).toMatchObject(before);
    expect([mine().source_quotes, mine().source_basis]).toEqual([undefined, undefined]);
    const asked = model.asked.length;
    describeIn(`Door hinge. ${WEAR} ${GAP} ${SAG}`);
    describe2(`Strap hinge. ${WEAR}`);
    await update();
    await runNext(options());
    expect(mine()).toMatchObject({ sources: expect.arrayContaining(full.sources), source_quotes: expect.arrayContaining(full.source_quotes) });
    expect([model.asked.length, await held()]).toEqual([asked, []]);
    noErrors();
  });
});

describe('来源消失、恢复、再变', () => {
  const TERM = '不采用带锥度的销轴端部';
  const BASE = `Door hinge. ${WEAR} ${GAP} ${SAG}`;
  const taper = (on: boolean) => copy.edit(`${FAMILY}/US90000001.yaml`, (d) => { d.independent_claims[0].elements[1].structure_terms = ['pin_joins_leaves', ...(on ? ['tapered_pin_end'] : [])]; });
  const open = async () => (await held()).filter((h) => !h.action);
  const outage = (on: boolean) => { model.special = on ? (step) => (step === 'review' ? failWith(500) : undefined) : undefined; };

  it('复核没做完时来源没有了：重试能做完，不为它花钱；恢复后接着用，也不重写', async () => {
    outage(true);
    await requestExtraction(db, FAM);
    const { job } = await run();
    outage(false);
    taper(false);
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    model.asked = [];
    await retryJob(db, job.id);
    expect(await run()).toMatchObject({ job: { id: job.id }, state: 'done' });
    expect([find(TERM), find('pin 的磨损'), Boolean(find('sleeve')), await held()]).toEqual([undefined, undefined, true, []]);
    expect(model.asked.map((a) => a.prompt).join()).not.toMatch(/带锥度的销轴端部|pin 的磨损/);
    expect((await getJob(db, job.id))!.extraction!.conclusions.map((x) => x.statement).join()).not.toContain('带锥度');
    taper(true);
    describeIn(BASE);
    model.asked = [];
    await update();
    expect([Boolean(find(TERM)), Boolean(find('pin 的磨损'))]).toEqual([true, true]);
    expect([model.count('split'), model.count('around'), model.count('fix')]).toEqual([0, 0, 0]);
    noErrors();
  });

  it('待处理里还没有发布的：来源没有了就收起，恢复后回到待处理，都不问模型', async () => {
    model.around = (said, item) => (item['要件'] === '带锥度的销轴端部' ? { ...said, lacking: ['KR1020900000002#1'] } : said);
    model.judge = (x) => (x['结论'].startsWith('pin') ? undefined : null);
    await extract();
    const before = (await open()).map((h) => [h.title, h.reason, h.draft]);
    expect(before).toHaveLength(2);
    const asked = model.asked.length;
    for (let i = 0; i < 2; i++) {
      taper(false);
      describeIn(`Door hinge. ${GAP} ${SAG}`);
      expect(await update()).toMatchObject({ state: 'done' });
      expect(await open()).toEqual([]);
      taper(true);
      describeIn(BASE);
      expect(await update()).toMatchObject({ state: 'done' });
      expect((await open()).map((h) => [h.title, h.reason, h.draft])).toEqual(before);
    }
    expect(model.asked.length).toBe(asked);
  });

  it('没写成的规避参考，来源没有了以后变成另一种结果：重新写一次', async () => {
    model.around = (said, item) => (item['要件'] === '带锥度的销轴端部' ? { ...said, lacking: [] } : said);
    await extract();
    taper(false);
    await update();
    model.around = undefined;
    taper(true);
    copy.edit(`${FAMILY}/KR1020900000002.yaml`, (d) => { d.independent_claims[0].elements[0].structure_terms.push('tapered_pin_end'); });
    await update();
    expect([Boolean(find(TERM)), await open()]).toEqual([true, []]);
  });

  it('已发布的说明书结论：说明书没有了进入待处理，原样恢复后自动关闭；换成新的内容则重新提炼', async () => {
    // 样例里手工录入的一条也引用说明书，改为引用权利要求才能换成没有说明书
    copy.edit(`${DOMAIN}/records/knowledge/basics.yaml`, (d) => { for (const k of d.knowledge) k.sources = k.sources.map((x: string) => x.replace('#description', '#1')); });
    await extract();
    const { record_id: id } = find('pin 的磨损');
    await mark(id);
    const asked = model.asked.length;
    const before = records();
    // 韩国那一件也没有说明书可用
    const gone = () => { describeIn(''); copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = ''; }); };
    const kr = JSON.parse(readFileSync(copy.path(`${FAMILY}/KR1020900000002.text.json`), 'utf8')).description;
    const others = ['EP90000003.1', 'DE209000000004', 'CN209000000005'];
    for (const x of others) copy.edit(`${FAMILY}/${x}.text.json`, (d) => { d.description = ''; });
    gone();
    await publish();
    expect(await update()).toMatchObject({ state: 'done' });
    expect((await open()).filter((h) => h.draft!.replaces === id)).toMatchObject([{ reason: expect.stringContaining('没有可用的说明书') }]);
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = kr; });
    describeIn(BASE);
    expect(await update()).toMatchObject({ state: 'done' });
    expect([await open(), records(), model.asked.length]).toEqual([[], before, asked]);
    expect((await inDb(id)).source_changed).toBe(false);
    // 没有了，再换成新的内容
    gone();
    await update();
    const grit = 'The pin wears because grit enters the hole.';
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: grit }] } : said);
    copy.edit(`${FAMILY}/KR1020900000002.text.json`, (d) => { d.description = kr; });
    describeIn(`Door hinge. ${grit} ${GAP} ${SAG}`);
    await update();
    expect(find('pin 的磨损')).toMatchObject({ record_id: id, statement: 'pin 的磨损来自 grit', reviewed_by: null });
    expect([await open(), (await inDb(id)).source_changed]).toEqual([[], false]);
    noErrors();
  });

  it('三次都没有改对的：同一版不再花钱，以后换上正确的内容会重新提炼', async () => {
    await extract();
    const { record_id: id } = find('pin 的磨损');
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, quotes: [{ text: 'Not in the text at all.' }] } : said);
    describeIn(`Door hinge. Rust. ${GAP} ${SAG}`);
    await update();
    expect(await open()).toMatchObject([{ draft: { replaces: id } }]);
    expect(await update()).toBeUndefined();
    const asked = model.asked.length;
    await extract();
    expect(model.asked.length).toBe(asked);
    const grit = 'The pin wears because grit enters the hole.';
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: grit }] } : said);
    describeIn(`Door hinge. ${grit} ${GAP} ${SAG}`);
    await update();
    expect([find('pin 的磨损').statement, await open(), (await inDb(id)).source_changed]).toEqual(['pin 的磨损来自 grit', [], false]);
  });

  it('改到一半模型出错、来源又恢复原样：不再白改一遍', async () => {
    await extract();
    const before = records();
    model.special = (step) => (step === 'fix' ? failWith(500) : undefined);
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    const failed = (await update())!;
    expect(failed.state).toBe('failed');
    model.special = undefined;
    model.asked = [];
    describeIn(BASE);
    await retryJob(db, failed.job.id);
    expect(await run()).toMatchObject({ state: 'done' });
    expect([records(), model.asked, await open()]).toEqual([before, [], []]);
  });

  it('规避参考的结果恢复原样后，待处理自动关闭，不再复核', async () => {
    await extract();
    const before = records();
    taper(false);
    await update();
    expect(await open()).toHaveLength(1);
    const asked = model.asked.length;
    taper(true);
    await update();
    expect([await open(), records(), model.asked.length]).toEqual([[], before, asked]);
  });
});

describe('Wiki 页面', () => {
  const page = (slug = `source/${FAM}`) => wikiBody(db, slug);
  const itemOf = async (id: string) => (await page()).split('\n- **').find((x) => x.includes(`[${id}]\n`))!;

  it('提炼时一起更新：写明逐字引文和各国结果，不写校验值；来源变了只加提示，重新提炼后去掉', async () => {
    await publish();
    await extract();
    const { record_id: id, source_basis } = find('pin 的磨损');
    expect(await page()).not.toMatch(/未经人工核对|审定/);
    expect(await itemOf(id)).toContain(`  - 引文 [US90000001#description]：\n\n    > ${WEAR}\n`);
    const around = find('不采用带锥度的销轴端部');
    expect(around.literal_check).toContain('不能判断');
    expect(await itemOf(around.record_id)).toContain(`字面：${around.literal_check}`);
    expect(await itemOf(around.record_id)).toContain('未经专利代理人审核');
    expect(await page('slot/demo-hinge/pin_joint')).toContain('leaf 会失效');
    for (const x of [...Object.values(source_basis.texts), around.source_basis.comparison.hash]) expect(await page()).not.toContain(x);
    expect(await page()).not.toContain('source_basis');
    // 说明书换了，还没有重新提炼
    describeIn(`Door hinge. ${GAP} ${SAG}`);
    await publish();
    const before = await itemOf(id);
    expect(before).toContain('  - 来源已变\n');
    expect(before).toContain('pin 的磨损来自 dust enters the hole');
    expect(await itemOf(around.record_id)).not.toContain('来源已变');
    const grit = 'The pin wears because grit enters the hole.';
    model.spoil = (said) => (said.statement.startsWith('pin') ? { ...said, statement: 'pin 的磨损来自 grit', quotes: [{ text: grit }] } : said);
    describeIn(`Door hinge. ${grit} ${GAP} ${SAG}`);
    await update();
    expect(await itemOf(id)).toContain(grit);
    expect(await page()).not.toContain('来源已变');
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
    expect((await getJob(db, fetched.job.id))).toMatchObject({ state: 'failed', step: 'distil', actId: failed.job.id, steps: expect.arrayContaining(['publish_split']) });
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

it('失效模式没有严重度，不影响部位和专利的判定；以前审定过的，内容没有变就保留，随来源更新则去掉', async () => {
  const judged = async () => { const { families, structures } = await findBySymptom(db, { symptom: 'leaf_sagging', countries: ['US'], on: '2026-12-20' }); return recordHash([families, structures]); };
  const modes = async () => (await findBySymptom(db, { symptom: 'leaf_sagging', countries: ['US'], on: '2026-12-20' })).failureModes;
  const before = await judged();
  await extract();
  const { record_id: id } = find('leaf 会失效');
  expect(await judged()).toBe(before);
  expect((await modes()).find((k) => k.recordId === id)).toMatchObject({ severity: null, reviewedBy: null });
  copy.edit(FILE, (d) => { d.knowledge.find((r: Item) => r.record_id === id).severity = '高'; });
  await mark(id);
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
