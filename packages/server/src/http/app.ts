import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import fastifyStatic from '@fastify/static';
import {
  AccountCreate, AccountState, can, type ReviewHints, type Wording, ChooseSlots, type Compared, CompareInput, ConclusionEdit, type ExportState, type HistoryList, HistoryQuery, ImportInput, type RecordHistory, RestoreInput, TRANSFER_MAX_MB, ConfirmKinds, CoverageInput, CustomerCheckCreate, CustomerCheckRevoke, CustomerCheckUpdate, DataSourceUpdate, DomainCreate, FirstAccount, JOB_KINDS, PATENT_JOB_STATES, Jurisdiction, KnowledgeCorrection, KnowledgeState, LoginInput, ManualKnowledgeCreate, MCP_QUERY_NAMES, MCP_TOOLS, McpTokenCreate, ModelCreate, ModelRevision, ModelSource, ModelStep, ModelTrial, ModelUpdate, PageQuery, PasswordChange, PasswordReset, PatentListImport, type Permission, PublishInput, RegisterCheckInput, Rename, ReportCreate, ReportReply, ReviewVersion, SCHEDULE_KINDS, ScheduleUpdate, SetupCode, SlotCreate, StepModel, TermDecision, UploadCreate, UploadProcess,
} from '@mech-design/shared';
import fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { changePassword, createAccount, listAccounts, logIn, logOut, resetPassword, type SessionUser, setAccountEnabled } from '../db/accounts.ts';
import { listChanges } from '../db/changes.ts';
import { type Db, describeError, UserError } from '../db/client.ts';
import { listCoverage } from '../db/coverage.ts';
import { createCustomerCheck, deleteCustomerCheck, deleteUnsettledCheck, listUnsettledChecks, updateCustomerCheck } from '../db/customer.ts';
import { listDataSources, updateDataSource } from '../db/data-sources.ts';
import { listDomains } from '../db/domains.ts';
import { listPageTexts, processUpload } from '../db/documents.ts';
import { countUnplaced } from '../db/fetching.ts';
import { closeJob, countBadges, getJob, getTodo, listJobLogs, listJobs, listPatentJobs, listSchedules, retryJob, runScheduleNow, updateSchedule } from '../db/jobs.ts';
import { createModel, deleteModel, listModelIds, listModels, type PassedTrials, setStepModel, testModel, tryModel, updateModel } from '../db/models.ts';
import { type Handler, setKnowledgeEnabled } from '../db/overrides.ts';
import {
  findFailures, getCatalog, getFamilyHead, getPatent, getSlot, getStatusMatrix, getStructure, listExpired, listKnowledge, listPatents,
} from '../db/portal.ts';
import { listRegister } from '../db/register.ts';
import { closeReport, createReport, listReports, listReportsToHandle } from '../db/reports.ts';
import { fetchStateOf, labelDomain, listHandled, listReview, type ReviewList, placeFamily, refetchPatent } from '../db/review.ts';
import { checkSetupCode, createFirstLead, finishSetup, type SetupStep, setupStep } from '../db/setup.ts';
import { searchLibrary } from '../db/search.ts';
import { listTerms } from '../db/terms.ts';
import { listManualSources, listUploads, type UploadedFile } from '../db/uploads.ts';
import { createMcpToken, listMcpCalls, listMcpTokens, revokeMcpToken } from '../db/mcp-tokens.ts';
import { type Original, type PatentOriginal, patentOriginal, readOriginal, uploadOriginal } from '../originals.ts';
import { mcpEndpoint } from '../mcp/server.ts';
import { runTool, toolSpec } from '../mcp/tools.ts';
import { ACCOUNT_TRIES, guard, limitTries, loginKey } from './auth.ts';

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
const PatentJobs = PageQuery.extend({ state: z.enum(PATENT_JOB_STATES, '没有这种状态').optional() });
const Schedule = z.enum(SCHEDULE_KINDS, '没有这项定期任务');
const Text = Countries.extend({ q: z.string().max(200, '最多输入 200 个字') });

const NO_HINTS: ReviewHints = { kinds: {}, conclusions: {} };
/** 处理时要改动记录并发布的操作，由启动方传入。没有这一条时返回 null */
export interface Reviewer {
  splitAgain: (docId: string, version: string, handler: Handler) => Promise<object | null>;
  confirmKinds: (docId: string, input: ConfirmKinds, handler: Handler) => Promise<object | null>;
  editConclusion: (id: number, edit: ConclusionEdit, handler: Handler) => Promise<object | null>;
  dropConclusion: (id: number, version: string, handler: Handler) => Promise<object | null>;
  /** 照另几国的原文写好结论并存下；没有这一条时返回 null */
  writeWordings: (id: number, version: string) => Promise<{ wordings: Wording[] } | null>;
  hintsFor: (review: ReviewList) => ReviewHints;
}

/** 管理品类和部位，立即生效，由启动方传入。slot 为空时指品类本身；没有这个品类或部位时返回 null */
export interface DomainManager {
  create: (input: DomainCreate, handler: Handler) => Promise<{ id: string }>;
  /** unchecked 是以前入库、还没有按新部位标注的家族数 */
  addSlot: (domain: string, input: SlotCreate, handler: Handler) => Promise<{ unchecked: number } | null>;
  rename: (domain: string, slot: string | null, name: string, handler: Handler) => Promise<object | null>;
  remove: (domain: string, slot: string | null, handler: Handler) => Promise<object | null>;
}

/** 发布或撤回攒着的改动，由启动方传入 */
export interface Publisher {
  publish: (checksum: string, handler: Handler) => Promise<{ version: number }>;
  withdraw: (id: number) => Promise<object | null>;
  registerCoverage: (input: CoverageInput, handler: Handler) => Promise<object>;
  /** 没有这件专利时返回 null */
  registerCheck: (docId: string, input: RegisterCheckInput, handler: Handler) => Promise<object | null>;
}

/** 修改历史、恢复，和记录文件的导入导出，由启动方传入 */
export interface RecordKeeper {
  list: (query: HistoryQuery) => Promise<HistoryList>;
  /** 没有这一条时返回 null */
  history: (kind: string, recordId: string) => Promise<RecordHistory | null>;
  /** 存为待发布的改动；没有这一版时返回 null */
  restore: (historyId: number, basis: string, handler: Handler) => Promise<object | null>;
  exported: () => Promise<ExportState>;
  /** 全部记录的 .zip */
  export: (handler: Handler) => Promise<Buffer>;
  compare: (data: string) => Promise<Compared>;
  import: (input: ImportInput, handler: Handler) => Promise<{ imported: number }>;
}

/** 门户的接口。登录、权限和跨站请求由 guard 统一检查，每条路由都要写明需要哪项权限，不写就不能启动。sessionCookie 是登录用的 cookie 名称；页面文件放在 webRoot；collection 表示带采集、处理和维护功能，启动门户时都打开；只有测试用不带这些功能的。runsJobs 表示有后台程序在运行任务；resolveTerm、reviewer、correctKnowledge、domainManager 和 publisher 等要改记录，由启动方传入；modelSecret 用来加密大模型的密钥 */
export function buildApp({ db, root, webRoot, collection = false, runsJobs = false, resolveTerm, reviewer, uploadFile, importPatentList, createManualKnowledge, correctKnowledge, domainManager, publisher, recordKeeper, modelSecret, setup = false, https, sessionCookie = 'mech_session', today = localToday }: {
  db: Db;
  webRoot?: string;
  collection?: boolean;
  runsJobs?: boolean;
  /** 原件所在的目录；没有指明时不能查看原件 */
  root?: string | undefined;
  /** 处理候选用语，存为待发布的改动 */
  resolveTerm?: (termId: string, decision: TermDecision, handler: Handler) => Promise<void>;
  reviewer?: Reviewer;
  uploadFile?: (input: UploadCreate, handler: Handler) => Promise<{ upload: UploadedFile; jobId: number | null }>;
  importPatentList?: (input: PatentListImport, handler: Handler) => Promise<{ jobs: { id: number; request: string }[]; query: string }>;
  createManualKnowledge?: (input: ManualKnowledgeCreate, handler: Handler) => Promise<{ recordId: string; kind: ManualKnowledgeCreate['kind']; source: string }>;
  /** 更正设计知识并处理这条报错，存为待发布的改动；没有这条报错时返回 null */
  correctKnowledge?: (reportId: number, input: KnowledgeCorrection, handler: Handler) => Promise<object | null>;
  domainManager?: DomainManager;
  publisher?: Publisher;
  recordKeeper?: RecordKeeper;
  modelSecret?: string | undefined;
  /** 新装的系统先在页面上完成首次配置 */
  setup?: boolean;
  /** 证书和私钥；有的话只用 https 访问 */
  https?: { cert: Buffer; key: Buffer } | undefined;
  sessionCookie?: string;
  today?: () => string;
}) {
  const app: FastifyInstance = fastify({ routerOptions: { maxParamLength: 200 }, ...(https ? { https } : {}) });
  const cookie = guard(app, db, sessionCookie, Boolean(https));
  const needs = (allow: Permission) => ({ config: { allow } });
  const [view, report, check, disable, manage] = [needs('view'), needs('report'), needs('check'), needs('disable'), needs('manage')];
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
      return reply.code(413).send({ message: request.url.startsWith('/api/uploads') ? '文件超过 30 MB 上限' : request.url.startsWith('/api/library') ? `文件超过 ${TRANSFER_MAX_MB} MB 上限` : '请求内容过大' });
    }
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ message: '请求不正确' });
    console.error(describeError(error));
    return reply.code(500).send({ message: `${request.method === 'GET' ? '读取' : '保存'}失败，请查看门户的日志` });
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ message: '没有找到' }));

  const id = (params: unknown) => (params as { id: string }).id;
  const attempt = limitTries();
  const attemptAccount = limitTries(Date.now, { max: ACCOUNT_TRIES, fixed: true });
  /** 与登录分开计数，免得在登录页试错几次，就让本人改不了密码 */
  const attemptChange = limitTries();
  app.post('/api/login', { config: { allow: 'public' } }, async (r, reply) => {
    const { username, password } = parse(LoginInput, r.body);
    const { user, token } = await attempt(loginKey(r, username), () => attemptAccount(username, () => logIn(db, username, password, Boolean(https))));
    cookie.keep(reply, token);
    return user;
  });
  // 登录前就要知道是先配置还是先登录；安装程序也用它判断门户有没有启动好
  app.get('/api/setup', { config: { allow: 'public' } }, async (): Promise<Api['setup']> => ({ step: setup ? await setupStep(db) : 'done' }));
  if (setup) {
    // 初始化码有 80 位随机数，试不出来，所以不限次数，免得别人把正在安装的人挡在外面
    app.post('/api/setup/code', { config: { allow: 'public' } }, async (r) => {
      await checkSetupCode(db, parse(z.strictObject({ code: SetupCode }), r.body).code);
      return {};
    });
    app.post('/api/setup/account', { config: { allow: 'public' } }, async (r, reply) => {
      const { user, token } = await createFirstLead(db, parse(FirstAccount, r.body), Boolean(https));
      cookie.keep(reply, token);
      return user;
    });
    app.put('/api/setup/finish', manage, async () => {
      await finishSetup(db);
      return {};
    });
  }
  app.get('/api/session', view, async (r) => r.session!.user);
  app.post('/api/logout', view, async (r, reply) => {
    await logOut(db, r.session!.token);
    cookie.clear(reply);
    return {};
  });
  app.put('/api/session/password', view, async (r) => {
    const session = r.session!;
    const { current, password } = parse(PasswordChange, r.body);
    await attemptChange(String(session.user.id), () => changePassword(db, session, current, password));
    return {};
  });
  app.get('/api/accounts', manage, () => listAccounts(db));
  app.post('/api/accounts', manage, async (r) => {
    await createAccount(db, r.session!, parse(AccountCreate, r.body));
    return {};
  });
  app.put('/api/accounts/:id/state', manage, async (r) => found(await setAccountEnabled(db, r.session!, parse(RowId, id(r.params)), parse(AccountState, r.body).enabled)));
  app.put('/api/accounts/:id/password', manage, async (r) => found(await resetPassword(db, r.session!, parse(RowId, id(r.params)), parse(PasswordReset, r.body).password)));

  const mcpContext = { db, collection, today };
  const allTokens = (r: FastifyRequest) => can(r.session!.user.role, 'manage');
  app.get('/api/mcp/tokens', view, (r) => listMcpTokens(db, r.session!.user, allTokens(r)));
  app.post('/api/mcp/tokens', view, (r) => createMcpToken(db, r.session!, parse(McpTokenCreate, r.body)));
  app.delete('/api/mcp/tokens/:id', view, async (r) => found(await revokeMcpToken(db, r.session!.user, allTokens(r), parse(RowId, id(r.params)))));
  app.get('/api/mcp/calls', manage, (r) => listMcpCalls(db, parse(PageQuery, r.query).page));
  /** 在页面上试查，返回的与第三方工具得到的相同；不计入调用记录 */
  app.post('/api/mcp/tools/:id', view, async (r) => {
    const name = parse(z.enum(MCP_QUERY_NAMES, '没有这个工具'), id(r.params));
    const { input } = toolSpec(name);
    return { tool: name, title: MCP_TOOLS[name], result: await runTool(mcpContext, name, parse(input, r.body)) };
  });
  const answer = mcpEndpoint(mcpContext);
  for (const method of ['GET', 'POST', 'DELETE'] as const) app.route({
    method, url: '/mcp', exposeHeadRoute: false, bodyLimit: 256 * 1024, config: { allow: 'token' },
    handler: async (r, reply) => {
      const stopped = new AbortController();
      reply.raw.once('close', () => stopped.abort());
      const headers = new Headers();
      for (const [name, value] of Object.entries(r.headers)) if (value !== undefined && !['authorization', 'cookie', 'content-length', 'transfer-encoding', 'connection'].includes(name)) headers.set(name, String(value));
      const response = await answer(new Request(new URL(r.url, 'http://localhost'), { method, headers, signal: stopped.signal, ...(method === 'POST' ? { body: JSON.stringify(r.body ?? null) } : {}) }), r.mcpToken!, r.body);
      reply.code(response.status);
      for (const [name, value] of response.headers) reply.header(name, value);
      return reply.send(response.body ? Readable.fromWeb(response.body as ReadableStream) : null);
    },
  });
  app.get('/api/catalog', view, async () => ({ ...(await getCatalog(db)), collection }));
  const handler = (r: FastifyRequest): Handler => ({ by: r.session!.user.displayName, on: today() });
  // 已停用的只给能恢复它的人看
  app.get('/api/knowledge', view, (r) => listKnowledge(db, { withDisabled: can(r.session!.user.role, 'disable') }));
  app.put('/api/knowledge/:id/state', disable, async (r) => found(await setKnowledgeEnabled(db, id(r.params), parse(KnowledgeState, r.body).enabled, handler(r))));
  app.get('/api/reports', view, () => listReports(db));
  app.post('/api/reports', report, async (r) => found(await createReport(db, parse(ReportCreate, r.body), handler(r))));
  const correct = collection ? correctKnowledge : undefined;
  app.get('/api/reports/handling', manage, async () => ({ canCorrect: Boolean(correct), reports: await listReportsToHandle(db, collection) }));
  app.put('/api/reports/:id', manage, async (r) => {
    const { result, note, again } = parse(ReportReply, r.body);
    return found(await closeReport(db, parse(RowId, id(r.params)), result, note, handler(r), again));
  });
  if (correct) app.put('/api/reports/:id/correction', manage, async (r) => found(await correct(parse(RowId, id(r.params)), parse(KnowledgeCorrection, r.body), handler(r))));
  /** 还没有标注部位的家族数。按部位查不到它们，须另行注明 */
  const unplaced = (domain: string) => (collection ? countUnplaced(db, domain) : 0);
  app.get('/api/slot', view, async (r) => {
    const query = parse(Slot, r.query);
    return { ...found(await getSlot(db, { ...query, on: today() })), unplaced: await unplaced(query.domain) };
  });
  app.get('/api/structures/:id', view, async (r) => {
    const data = found(await getStructure(db, { recordId: id(r.params), ...parse(Countries, r.query), on: today() }));
    return { ...data, unplaced: await unplaced(data.structure.domainId) };
  });
  app.get('/api/patents', view, async (r) => {
    const query = parse(Slot, r.query);
    return { ...(await listPatents(db, { ...query, on: today() })), unplaced: await unplaced(query.domain) };
  });
  app.get('/api/patents/expired', view, () => listExpired(db));
  const original = async (docId: string) => (root ? await patentOriginal(db, root, docId, collection) : null);
  app.get('/api/patents/:id', view, async (r) => {
    const patent = found(await getPatent(db, id(r.params)));
    const saved = await original(id(r.params));
    return { ...patent, fetching: collection ? await fetchStateOf(db, id(r.params)) : null, original: saved?.file?.format ?? null, pdf: saved?.pdf ?? null };
  });
  const sendOriginal = async (reply: FastifyReply, file: Parameters<typeof readOriginal>[0]) => {
    const { data, headers } = await readOriginal(file);
    return reply.headers(headers).send(data);
  };
  app.get('/api/patents/:id/original', view, async (r, reply) => sendOriginal(reply, (await original(id(r.params)))?.file));
  const checkKey = (params: unknown) => ({ docId: id(params), country: parse(z.string().min(1, '国家不正确').max(20, '国家不正确'), (params as { country: string }).country) });
  /** 登记本公司查册：保存后立即生效，不写进知识库 */
  app.post('/api/patents/:id/customer-checks/:country', check, async (r) => {
    const { docId, country } = checkKey(r.params);
    const saved = await createCustomerCheck(db, docId, country, parse(CustomerCheckCreate, r.body));
    if (!saved) throw Object.assign(new UserError(`${docId} 在 ${country} 没有法律状态，不能登记查册`), { statusCode: 404 });
    return saved;
  });
  // 以下按登记时的编号和国家指明是哪一条，只动这一条
  app.put('/api/customer-checks/:id/:country', check, async (r) => {
    const { docId, country } = checkKey(r.params);
    return found(await updateCustomerCheck(db, docId, country, parse(CustomerCheckUpdate, r.body)));
  });
  app.delete('/api/customer-checks/:id/:country', check, async (r) => {
    const { docId, country } = checkKey(r.params);
    return found(await deleteCustomerCheck(db, docId, country, parse(CustomerCheckRevoke, r.body).updatedAt));
  });
  /** 须由人处理的查册：专利换了编号等原因对应不上，结论互相矛盾，或登记后有新的公开文本 */
  app.get('/api/customer-checks/unsettled', check, () => listUnsettledChecks(db));
  app.delete('/api/customer-checks/unsettled/:id/:country', check, async (r) => {
    const { docId, country } = checkKey(r.params);
    return found(await deleteUnsettledCheck(db, docId, country, parse(CustomerCheckRevoke, r.body).updatedAt));
  });
  app.get('/api/families/:id', view, async (r) => found(await getFamilyHead(db, id(r.params))));
  app.get('/api/status', view, (r) => getStatusMatrix(db, parse(Countries, r.query).countries));
  app.get('/api/search', view, (r) => {
    const { q, countries: places } = parse(Text, r.query);
    return searchLibrary(db, { text: q, countries: places, on: today() });
  });
  app.get('/api/failures', view, (r) => {
    const { q, countries: places } = parse(Text, r.query);
    return findFailures(db, { text: q, countries: places, on: today() });
  });
  if (collection) {
    app.get('/api/data-sources', manage, () => listDataSources(db));
    app.put('/api/data-sources/:id', manage, async (r) => found(await updateDataSource(db, parse(RowId, id(r.params)), parse(DataSourceUpdate, r.body))));
    app.get('/api/models', manage, () => listModels(db, modelSecret));
    const passed: PassedTrials = new Set();
    app.post('/api/model-ids', manage, (r) => listModelIds(db, parse(ModelSource, r.body), modelSecret));
    app.post('/api/model-trials', manage, (r) => tryModel(db, parse(ModelTrial, r.body), passed, modelSecret));
    app.post('/api/models', manage, (r) => createModel(db, parse(ModelCreate, r.body), passed, modelSecret));
    app.put('/api/models/:id', manage, async (r) => found(await updateModel(db, parse(RowId, id(r.params)), parse(ModelUpdate, r.body), passed, modelSecret)));
    app.delete('/api/models/:id', manage, async (r) => found(await deleteModel(db, parse(RowId, id(r.params)), parse(ModelRevision, r.body).revision)));
    app.post('/api/models/:id/test', manage, async (r) => found(await testModel(db, parse(RowId, id(r.params)), parse(ModelRevision, r.body).revision, modelSecret)));
    app.put('/api/model-steps/:id', manage, (r) => setStepModel(db, parse(ModelStep, id(r.params)), parse(StepModel, r.body).modelId));
    app.get('/api/todo', manage, () => getTodo(db, today()));
    app.get('/api/badges', manage, () => countBadges(db));
    app.get('/api/jobs', manage, (r) => listJobs(db, parse(Kinds, r.query).kinds, parse(PageQuery, r.query).page));
    app.get('/api/jobs/patents', manage, (r) => {
      const { state, page } = parse(PatentJobs, r.query);
      return listPatentJobs(db, state, page);
    });
    app.get('/api/jobs/:id/logs', manage, (r) => listJobLogs(db, parse(RowId, id(r.params))));
    app.get('/api/jobs/:id', manage, async (r) => {
      const job = found(await getJob(db, parse(RowId, id(r.params))));
      return { ...job, file: job.file && { ...job.file, original: (root && (await uploadOriginal(db, root, job.file.id))?.format) || null } };
    });
    const mustRun = () => { if (!runsJobs) throw new UserError('这里不运行任务。开发环境请用 pnpm dev 启动门户，不加 --demo'); };
    app.post('/api/jobs/:id/retry', manage, async (r) => {
      mustRun();
      return found(await retryJob(db, parse(RowId, id(r.params))));
    });
    app.post('/api/jobs/:id/close', manage, async (r) => found(await closeJob(db, parse(RowId, id(r.params)))));
    app.get('/api/schedules', manage, () => listSchedules(db));
    app.put('/api/schedules/:id', manage, (r) => updateSchedule(db, parse(Schedule, id(r.params)), parse(ScheduleUpdate, r.body)));
    app.post('/api/schedules/:id/run', manage, (r) => {
      mustRun();
      return runScheduleNow(db, parse(Schedule, id(r.params)), handler(r).by);
    });
    app.get('/api/terms', manage, () => listTerms(db));
    if (resolveTerm) {
      app.put('/api/terms/:id', manage, async (r) => {
        await resolveTerm(id(r.params), parse(TermDecision, r.body), handler(r));
        return {};
      });
    }
    app.get('/api/review', manage, async () => {
      const review = await listReview(db);
      return { ...review, hints: reviewer?.hintsFor(review) ?? NO_HINTS };
    });
    app.get('/api/review/handled', manage, (r) => listHandled(db, parse(PageQuery, r.query).page));
    app.post('/api/patents/:id/refetch', manage, async (r) => {
      mustRun();
      return found(await refetchPatent(db, id(r.params), handler(r)));
    });
    app.put('/api/unplaced/:id/slots', manage, async (r) => {
      mustRun();
      return placeFamily(db, id(r.params), parse(ChooseSlots, r.body).slots, handler(r));
    });
    app.post('/api/domains/:id/label', manage, async (r) => {
      mustRun();
      return found(await labelDomain(db, id(r.params), handler(r).by));
    });
    if (domainManager) {
      const slotId = (params: unknown) => (params as { slot: string }).slot;
      app.get('/api/domains', manage, () => listDomains(db));
      app.post('/api/domains', manage, (r) => domainManager.create(parse(DomainCreate, r.body), handler(r)));
      app.put('/api/domains/:id', manage, async (r) => found(await domainManager.rename(id(r.params), null, parse(Rename, r.body).name, handler(r))));
      app.delete('/api/domains/:id', manage, async (r) => found(await domainManager.remove(id(r.params), null, handler(r))));
      app.post('/api/domains/:id/slots', manage, async (r) => found(await domainManager.addSlot(id(r.params), parse(SlotCreate, r.body), handler(r))));
      app.put('/api/domains/:id/slots/:slot', manage, async (r) => found(await domainManager.rename(id(r.params), slotId(r.params), parse(Rename, r.body).name, handler(r))));
      app.delete('/api/domains/:id/slots/:slot', manage, async (r) => found(await domainManager.remove(id(r.params), slotId(r.params), handler(r))));
    }
    if (reviewer) {
      app.post('/api/conclusions/:id/wordings', manage, async (r) => found(await reviewer.writeWordings(parse(RowId, id(r.params)), parse(ReviewVersion, r.body).version)));
      app.post('/api/patents/:id/split', manage, async (r) => found(await reviewer.splitAgain(id(r.params), parse(ReviewVersion, r.body).version, handler(r))));
      app.put('/api/patents/:id/claim-kinds', manage, async (r) => found(await reviewer.confirmKinds(id(r.params), parse(ConfirmKinds, r.body), handler(r))));
      app.post('/api/conclusions/:id/drop', manage, async (r) => found(await reviewer.dropConclusion(parse(RowId, id(r.params)), parse(ReviewVersion, r.body).version, handler(r))));
      app.put('/api/conclusions/:id', manage, async (r) => found(await reviewer.editConclusion(parse(RowId, id(r.params)), parse(ConclusionEdit, r.body), handler(r))));
    }
    if (publisher) {
      app.get('/api/changes', manage, () => listChanges(db));
      app.post('/api/changes/publish', manage, (r) => publisher.publish(parse(PublishInput, r.body).checksum, handler(r)));
      app.get('/api/coverage', manage, () => listCoverage(db, today()));
      app.post('/api/coverage', manage, (r) => publisher.registerCoverage(parse(CoverageInput, r.body), handler(r)));
      app.get('/api/register', manage, () => listRegister(db));
      app.post('/api/patents/:id/register-check', manage, async (r) => found(await publisher.registerCheck(id(r.params), parse(RegisterCheckInput, r.body), handler(r))));
      app.delete('/api/changes/:id', manage, async (r) => found(await publisher.withdraw(parse(RowId, id(r.params)))));
    }
    if (recordKeeper) {
      app.get('/api/history', manage, (r) => recordKeeper.list(parse(HistoryQuery, r.query)));
      app.get('/api/history/:kind/:id', manage, async (r) => found(await recordKeeper.history((r.params as { kind: string }).kind, id(r.params))));
      app.post('/api/history/:id/restore', manage, async (r) => found(await recordKeeper.restore(parse(RowId, id(r.params)), parse(RestoreInput, r.body).basis, handler(r))));
      app.get('/api/library', manage, () => recordKeeper.exported());
      app.post('/api/library/export', manage, async (r, reply) => {
        const data = await recordKeeper.export(handler(r));
        return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="records-${today()}.zip"`).send(data);
      });
      // 按 base64 传，约多三分之一
      const large = { ...manage, bodyLimit: Math.ceil((TRANSFER_MAX_MB * 1024 * 1024 * 4) / 3) + 4 * 1024 * 1024 };
      app.post('/api/library/compare', large, (r) => recordKeeper.compare(parse(CompareInput, r.body).data));
      app.post('/api/library/import', large, (r) => recordKeeper.import(parse(ImportInput, r.body), handler(r)));
    }
    app.get('/api/uploads', manage, (r) => listUploads(db, parse(PageQuery, r.query).page));
    // 书和标准有版权，只给上传的人看
    app.get('/api/uploads/:id/original', manage, async (r, reply) => sendOriginal(reply, root ? await uploadOriginal(db, root, parse(RowId, id(r.params))) : null));
    app.get('/api/uploads/:id/pages', manage, (r) => listPageTexts(db, parse(RowId, id(r.params))));
    app.post('/api/uploads/:id/process', manage, async (r) => {
      mustRun();
      return found(await processUpload(db, parse(RowId, id(r.params)), parse(UploadProcess, r.body ?? {}).redo, handler(r).by));
    });
    app.get('/api/manual-sources', manage, () => listManualSources(db));
    if (uploadFile) {
      app.post('/api/uploads', { ...manage, bodyLimit: 45 * 1024 * 1024 }, (r) => uploadFile(parse(UploadCreate, r.body), handler(r)));
    }
    if (importPatentList) {
      app.post('/api/uploads/patent-list', manage, (r) => importPatentList(parse(PatentListImport, r.body), handler(r)));
    }
    if (createManualKnowledge) {
      app.post('/api/knowledge/manual', manage, (r) => createManualKnowledge(parse(ManualKnowledgeCreate, r.body), handler(r)));
    }
  }
  if (webRoot) {
    // 页面文件里没有数据，登录页也要靠它打开
    app.register(async (pages) => {
      pages.addHook('onRoute', (route) => { route.config = { ...route.config, allow: 'public' }; });
      await pages.register(fastifyStatic, { root: webRoot });
    });
  }
  return app;
}

/** 接口地址与返回内容，供页面取类型 */
export interface Api {
  setup: { step: SetupStep };
  session: SessionUser;
  accounts: Awaited<ReturnType<typeof listAccounts>>;
  catalog: Awaited<ReturnType<typeof getCatalog>> & { collection: boolean };
  mcpTokens: Awaited<ReturnType<typeof listMcpTokens>>;
  mcpTokenCreated: Awaited<ReturnType<typeof createMcpToken>>;
  mcpCalls: Awaited<ReturnType<typeof listMcpCalls>>;
  mcpTrial: { tool: string; title: string; result: Record<string, unknown> };
  knowledge: Awaited<ReturnType<typeof listKnowledge>>;
  reports: Awaited<ReturnType<typeof listReports>>;
  reportsToHandle: { canCorrect: boolean; reports: Awaited<ReturnType<typeof listReportsToHandle>> };
  slot: NonNullable<Awaited<ReturnType<typeof getSlot>>> & { unplaced: number };
  structure: NonNullable<Awaited<ReturnType<typeof getStructure>>> & { unplaced: number };
  patents: Awaited<ReturnType<typeof listPatents>> & { unplaced: number };
  expired: Awaited<ReturnType<typeof listExpired>>;
  /** original 是保存的原件的格式，没有保存的为空；看的是网页时，pdf 写明为什么不是 PDF */
  patent: NonNullable<Awaited<ReturnType<typeof getPatent>>> & { original: Original['format'] | null; pdf: PatentOriginal['pdf']; fetching: Awaited<ReturnType<typeof fetchStateOf>> };
  checkSaved: NonNullable<Awaited<ReturnType<typeof createCustomerCheck>>>;
  unsettledChecks: Awaited<ReturnType<typeof listUnsettledChecks>>;
  family: NonNullable<Awaited<ReturnType<typeof getFamilyHead>>>;
  status: Awaited<ReturnType<typeof getStatusMatrix>>;
  search: Awaited<ReturnType<typeof searchLibrary>>;
  failures: Awaited<ReturnType<typeof findFailures>>;
  domains: Awaited<ReturnType<typeof listDomains>>;
  domainAdded: { id: string };
  slotAdded: { unchecked: number };
  dataSources: Awaited<ReturnType<typeof listDataSources>>;
  models: Awaited<ReturnType<typeof listModels>>;
  modelIds: Awaited<ReturnType<typeof listModelIds>>;
  todo: Awaited<ReturnType<typeof getTodo>>;
  badges: Awaited<ReturnType<typeof countBadges>>;
  jobs: Awaited<ReturnType<typeof listJobs>>;
  patentJobs: Awaited<ReturnType<typeof listPatentJobs>>;
  jobLogs: Awaited<ReturnType<typeof listJobLogs>>;
  job: Omit<NonNullable<Awaited<ReturnType<typeof getJob>>>, 'file'> & { file: (NonNullable<NonNullable<Awaited<ReturnType<typeof getJob>>>['file']> & { original: Original['format'] | null }) | null };
  uploadPages: Awaited<ReturnType<typeof listPageTexts>>;
  schedules: Awaited<ReturnType<typeof listSchedules>>;
  terms: Awaited<ReturnType<typeof listTerms>>;
  review: ReviewList & { hints: ReviewHints };
  wordings: { wordings: Wording[] };
  handled: Awaited<ReturnType<typeof listHandled>>;
  changes: Awaited<ReturnType<typeof listChanges>>;
  coverage: Awaited<ReturnType<typeof listCoverage>>;
  register: Awaited<ReturnType<typeof listRegister>>;
  published: { version: number };
  familyPlaced: Awaited<ReturnType<typeof placeFamily>>;
  domainLabelled: NonNullable<Awaited<ReturnType<typeof labelDomain>>>;
  history: HistoryList;
  recordHistory: RecordHistory;
  exportState: ExportState;
  compared: Compared;
  recordsImported: { imported: number };
  uploads: Awaited<ReturnType<typeof listUploads>>;
  uploadProcessed: NonNullable<Awaited<ReturnType<typeof processUpload>>>;
  manualSources: Awaited<ReturnType<typeof listManualSources>>;
  uploadCreated: { upload: UploadedFile; jobId: number | null };
  patentListImported: { jobs: { id: number; request: string }[]; query: string };
  manualKnowledgeCreated: { recordId: string; kind: ManualKnowledgeCreate['kind']; source: string };
}
