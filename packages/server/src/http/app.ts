import fastifyStatic from '@fastify/static';
import {
  CustomerCheckInput, DataSourceUpdate, JOB_KINDS, Jurisdiction, ManualKnowledgeCreate, ModelCreate, ModelRevision, ModelSource, ModelStep, ModelTrial, ModelUpdate, PatentListImport, SCHEDULE_KINDS, ScheduleUpdate, StepModel, TermDecision, UploadCreate,
} from '@mech-design/shared';
import fastify from 'fastify';
import { z } from 'zod';
import { type Db, UserError } from '../db/client.ts';
import { deleteCustomerCheck, saveCustomerCheck } from '../db/customer.ts';
import { listDataSources, updateDataSource } from '../db/data-sources.ts';
import { countUnplaced } from '../db/fetching.ts';
import { closeJob, getJob, getTodo, listJobs, listSchedules, retryJob, runScheduleNow, updateSchedule } from '../db/jobs.ts';
import { createModel, deleteModel, listModelIds, listModels, type PassedTrials, setStepModel, testModel, tryModel, updateModel } from '../db/models.ts';
import {
  findFailures, getCatalog, getFamilyHead, getPatent, getSlot, getStatusMatrix, getStructure, listExpired, listKnowledge, listPatents,
} from '../db/portal.ts';
import { searchLibrary } from '../db/search.ts';
import { listTerms } from '../db/terms.ts';
import { listManualSources, listUploads, type UploadedFile } from '../db/uploads.ts';

/** 按本机时区取今天；用 UTC 的话，早上 8 点前会差一天 */
const localToday = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

const countries = z.string().default('').transform((s) => [...new Set(s.split(',').filter(Boolean))]).pipe(z.array(Jurisdiction));
const Countries = z.object({ countries });
const Slot = Countries.extend({ domain: z.string().min(1), slot: z.string().min(1) });
const RowId = z.coerce.number('编号不正确').int('编号不正确').min(1, '编号不正确').max(2_147_483_647, '编号不正确');
const Kinds = z.object({ kinds: z.string().default('').transform((s) => s.split(',').filter(Boolean)).pipe(z.array(z.enum(JOB_KINDS, '没有这种任务'))) });
const Schedule = z.enum(SCHEDULE_KINDS, '没有这项定期任务');
const Text = Countries.extend({ q: z.string().max(200, '最多输入 200 个字') });

/** 门户的接口。还没有登录，只能监听本机地址；写入的接口必须带 JSON 内容，别的网站提交的表单不会生效。页面文件放在 webRoot；collection 只在产品方的采集环境打开，客户数据库没有这些表。runsJobs 表示有后台程序在运行任务；resolveTerm 改动 records/ 并发布，由启动方传入；modelSecret 用来加密大模型的密钥 */
export function buildApp({ db, webRoot, collection = false, runsJobs = false, resolveTerm, uploadFile, importPatentList, createManualKnowledge, modelSecret, today = localToday }: {
  db: Db;
  webRoot?: string;
  collection?: boolean;
  runsJobs?: boolean;
  resolveTerm?: (termId: string, decision: TermDecision) => Promise<void>;
  uploadFile?: (input: UploadCreate) => Promise<{ upload: UploadedFile; jobId: number | null }>;
  importPatentList?: (input: PatentListImport) => Promise<{ jobs: { id: number; request: string }[]; query: string }>;
  createManualKnowledge?: (input: ManualKnowledgeCreate) => Promise<{ recordId: string; kind: ManualKnowledgeCreate['kind']; source: string }>;
  modelSecret?: string | undefined;
  today?: () => string;
}) {
  const app = fastify({ routerOptions: { maxParamLength: 200 } });
  const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
    const result = schema.safeParse(value);
    if (!result.success) throw new UserError(result.error.issues[0]?.message ?? '参数不正确');
    return result.data;
  };
  const found = <T>(value: T | null): T => {
    if (value === null) throw Object.assign(new UserError('没有找到'), { statusCode: 404 });
    return value;
  };
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof UserError) return reply.code(error.statusCode ?? 400).send({ message: error.message });
    if (error.statusCode === 413) {
      return reply.code(413).send({ message: request.url.startsWith('/api/uploads') ? '文件超过 30 MB 上限' : '请求内容过大' });
    }
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ message: '请求不正确' });
    console.error(error);
    return reply.code(500).send({ message: `${request.method === 'GET' ? '读取' : '保存'}失败，请查看启动门户的窗口里的报错` });
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ message: '没有找到' }));

  const id = (params: unknown) => (params as { id: string }).id;
  app.get('/api/catalog', async () => ({ ...(await getCatalog(db)), collection }));
  app.get('/api/knowledge', () => listKnowledge(db));
  /** 还没有标注部位的家族数。按部位查不到它们，须另行注明 */
  const unplaced = (domain: string) => (collection ? countUnplaced(db, domain) : 0);
  app.get('/api/slot', async (r) => {
    const query = parse(Slot, r.query);
    return { ...found(await getSlot(db, { ...query, on: today() })), unplaced: await unplaced(query.domain) };
  });
  app.get('/api/structures/:id', async (r) => {
    const data = found(await getStructure(db, { recordId: id(r.params), ...parse(Countries, r.query), on: today() }));
    return { ...data, unplaced: await unplaced(data.structure.domainId) };
  });
  app.get('/api/patents', async (r) => {
    const query = parse(Slot, r.query);
    return { ...(await listPatents(db, { ...query, on: today() })), unplaced: await unplaced(query.domain) };
  });
  app.get('/api/patents/expired', () => listExpired(db));
  app.get('/api/patents/:id', async (r) => found(await getPatent(db, id(r.params))));
  const checkKey = (params: unknown) => ({ docId: id(params), country: parse(z.string().min(1, '国家不正确').max(20, '国家不正确'), (params as { country: string }).country) });
  /** 本公司查册：保存后立即生效，不进知识包 */
  app.put('/api/patents/:id/customer-checks/:country', async (r) => {
    const { docId, country } = checkKey(r.params);
    const input = parse(CustomerCheckInput, r.body);
    if (!(await saveCustomerCheck(db, docId, country, input))) throw Object.assign(new UserError(`${docId} 在 ${country} 没有法律状态，不能登记查册`), { statusCode: 404 });
    return {};
  });
  app.delete('/api/patents/:id/customer-checks/:country', async (r) => {
    const { docId, country } = checkKey(r.params);
    return found(await deleteCustomerCheck(db, docId, country));
  });
  app.get('/api/families/:id', async (r) => found(await getFamilyHead(db, id(r.params))));
  app.get('/api/status', (r) => getStatusMatrix(db, parse(Countries, r.query).countries));
  app.get('/api/search', (r) => {
    const { q, countries: places } = parse(Text, r.query);
    return searchLibrary(db, { text: q, countries: places, on: today() });
  });
  app.get('/api/failures', (r) => {
    const { q, countries: places } = parse(Text, r.query);
    return findFailures(db, { text: q, countries: places, on: today() });
  });
  if (collection) {
    app.get('/api/data-sources', () => listDataSources(db));
    app.put('/api/data-sources/:id', async (r) => found(await updateDataSource(db, parse(RowId, id(r.params)), parse(DataSourceUpdate, r.body))));
    app.get('/api/models', () => listModels(db, modelSecret));
    const passed: PassedTrials = new Set();
    app.post('/api/model-ids', (r) => listModelIds(db, parse(ModelSource, r.body), modelSecret));
    app.post('/api/model-trials', (r) => tryModel(db, parse(ModelTrial, r.body), passed, modelSecret));
    app.post('/api/models', (r) => createModel(db, parse(ModelCreate, r.body), passed, modelSecret));
    app.put('/api/models/:id', async (r) => found(await updateModel(db, parse(RowId, id(r.params)), parse(ModelUpdate, r.body), passed, modelSecret)));
    app.delete('/api/models/:id', async (r) => found(await deleteModel(db, parse(RowId, id(r.params)), parse(ModelRevision, r.body).revision)));
    app.post('/api/models/:id/test', async (r) => found(await testModel(db, parse(RowId, id(r.params)), parse(ModelRevision, r.body).revision, modelSecret)));
    app.put('/api/model-steps/:id', (r) => setStepModel(db, parse(ModelStep, id(r.params)), parse(StepModel, r.body).modelId));
    app.get('/api/todo', () => getTodo(db, today()));
    app.get('/api/jobs', (r) => listJobs(db, parse(Kinds, r.query).kinds));
    app.get('/api/jobs/:id', async (r) => found(await getJob(db, parse(RowId, id(r.params)))));
    const mustRun = () => { if (!runsJobs) throw new UserError('这里不运行任务，请用 pnpm dev 启动门户，不加 --demo'); };
    app.post('/api/jobs/:id/retry', async (r) => {
      mustRun();
      return found(await retryJob(db, parse(RowId, id(r.params))));
    });
    app.post('/api/jobs/:id/close', async (r) => found(await closeJob(db, parse(RowId, id(r.params)))));
    app.get('/api/schedules', () => listSchedules(db));
    app.put('/api/schedules/:id', (r) => updateSchedule(db, parse(Schedule, id(r.params)), parse(ScheduleUpdate, r.body)));
    app.post('/api/schedules/:id/run', (r) => {
      mustRun();
      return runScheduleNow(db, parse(Schedule, id(r.params)));
    });
    app.get('/api/terms', () => listTerms(db));
    if (resolveTerm) {
      app.put('/api/terms/:id', async (r) => {
        await resolveTerm(id(r.params), parse(TermDecision, r.body));
        return {};
      });
    }
    app.get('/api/uploads', () => listUploads(db));
    app.get('/api/manual-sources', () => listManualSources(db));
    if (uploadFile) {
      app.post('/api/uploads', { bodyLimit: 45 * 1024 * 1024 }, (r) => uploadFile(parse(UploadCreate, r.body)));
    }
    if (importPatentList) {
      app.post('/api/uploads/patent-list', (r) => importPatentList(parse(PatentListImport, r.body)));
    }
    if (createManualKnowledge) {
      app.post('/api/knowledge/manual', (r) => createManualKnowledge(parse(ManualKnowledgeCreate, r.body)));
    }
  }
  if (webRoot) app.register(fastifyStatic, { root: webRoot });
  return app;
}

/** 接口地址与返回内容，供页面取类型 */
export interface Api {
  catalog: Awaited<ReturnType<typeof getCatalog>> & { collection: boolean };
  knowledge: Awaited<ReturnType<typeof listKnowledge>>;
  slot: NonNullable<Awaited<ReturnType<typeof getSlot>>> & { unplaced: number };
  structure: NonNullable<Awaited<ReturnType<typeof getStructure>>> & { unplaced: number };
  patents: Awaited<ReturnType<typeof listPatents>> & { unplaced: number };
  expired: Awaited<ReturnType<typeof listExpired>>;
  patent: NonNullable<Awaited<ReturnType<typeof getPatent>>>;
  family: NonNullable<Awaited<ReturnType<typeof getFamilyHead>>>;
  status: Awaited<ReturnType<typeof getStatusMatrix>>;
  search: Awaited<ReturnType<typeof searchLibrary>>;
  failures: Awaited<ReturnType<typeof findFailures>>;
  dataSources: Awaited<ReturnType<typeof listDataSources>>;
  models: Awaited<ReturnType<typeof listModels>>;
  modelIds: Awaited<ReturnType<typeof listModelIds>>;
  todo: Awaited<ReturnType<typeof getTodo>>;
  jobs: Awaited<ReturnType<typeof listJobs>>;
  job: NonNullable<Awaited<ReturnType<typeof getJob>>>;
  schedules: Awaited<ReturnType<typeof listSchedules>>;
  terms: Awaited<ReturnType<typeof listTerms>>;
  uploads: Awaited<ReturnType<typeof listUploads>>;
  manualSources: Awaited<ReturnType<typeof listManualSources>>;
  uploadCreated: { upload: UploadedFile; jobId: number | null };
  patentListImported: { jobs: { id: number; request: string }[]; query: string };
  manualKnowledgeCreated: { recordId: string; kind: ManualKnowledgeCreate['kind']; source: string };
}
