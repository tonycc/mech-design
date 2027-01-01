import {
  BACKGROUND_KINDS, CHANGE_KINDS, type ChangeKind, type ChangePayload, type ConclusionDraft, type JobOrigin, type OtherVersion, type Wording, TERM_VERDICTS, JOB_KINDS, JOB_STATES, JOB_STEPS, LOG_LEVELS, MODEL_APIS, MODEL_STEPS, PAGE_STATES, REVIEW_ACTIONS, SCHEDULE_KINDS, SOURCE_STATES, type SourceQuote, type StructureTerm, UPLOAD_FORMATS, UPLOAD_KINDS,
} from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { oneOf } from './one-of.ts';

// 采集、处理和发布用的表，只管理过程，知识在 library-schema.ts 的 library_records 里；迁移单独放在 migrations/collection

export const dataSources = pgTable(
  'data_sources',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull().unique('data_source_name_unique'),
    url: text('url').notNull(),
    intervalSeconds: integer('interval_seconds').notNull(),
    retries: integer('retries').notNull(),
    state: text('state', { enum: SOURCE_STATES }).notNull(),
    /** 每次修改加 1 */
    revision: integer('revision').notNull().default(1),
    /** 下一次最早何时可以抓取，各进程共用，由程序维护 */
    nextFetchAt: timestamp('next_fetch_at', { withTimezone: true }),
    /** 对方要求放慢或拒绝访问时，暂停到这个时间 */
    pausedUntil: timestamp('paused_until', { withTimezone: true }),
  },
  (t) => [
    oneOf('data_source_state_valid', t.state, SOURCE_STATES),
    check('data_source_limits_valid', sql`${t.intervalSeconds} >= 1 and ${t.retries} between 0 and 10`),
  ],
);

/** 每个任务从抓取一直到发布拆解结果。失败的重试时仍用这一行，成功后就不再是失败的 */
export const ingestJobs = pgTable(
  'ingest_jobs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: text('kind', { enum: JOB_KINDS }).notNull(),
    /** 手动抓取的为输入的专利号，论文、标准和手册为来源编号，补标部位和归并名称的为品类编号，其余为家族编号 */
    request: text('request').notNull(),
    /** 抓取或上传时指明的品类、部位、上传记录与检索式，重试时照用 */
    place: jsonb('place').$type<{ domain?: string; slots?: string[]; uploadId?: number; query?: string }>().notNull().default({}),
    state: text('state', { enum: JOB_STATES }).notNull(),
    /** 正在做或停在哪一步 */
    step: text('step', { enum: JOB_STEPS }).notNull(),
    familyId: text('family_id'),
    /** 要拆解哪些：家族编号或专利编号，抓取完成时确定；归并名称的是这一次的新名称 */
    targets: jsonb('targets').$type<string[]>().notNull().default([]),
    /** 失败原因 */
    problem: text('problem'),
    /** 开始过几次 */
    runs: integer('runs').notNull().default(0),
    /** 没有进展而接连中断的次数，太多就不再自动继续 */
    interruptions: integer('interruptions').notNull().default(0),
    /** 为什么、由谁发起；开始记录以前的为空 */
    origin: jsonb('origin').$type<JobOrigin>(),
    /** 抓取或上传完接着提炼的，是哪个任务的最后一步 */
    parentId: integer('parent_id'),
    /** 重试不改，用来判断哪些原件是这个任务取的 */
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    oneOf('ingest_job_kind_valid', t.kind, JOB_KINDS),
    oneOf('ingest_job_state_valid', t.state, JOB_STATES),
    oneOf('ingest_job_step_valid', t.step, JOB_STEPS),
    index('ingest_jobs_parent').on(t.parentId),
    // 同一件事没有做完时不另建任务
    uniqueIndex('ingest_jobs_open').on(t.kind, t.request).where(sql`state in ('queued', 'running', 'failed')`),
  ],
);

/** 任务每一步的结果，只增不改 */
export const jobLogs = pgTable(
  'job_logs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    jobId: integer('job_id').notNull().references(() => ingestJobs.id),
    step: text('step', { enum: JOB_STEPS }).notNull(),
    level: text('level', { enum: LOG_LEVELS }).notNull(),
    message: text('message').notNull(),
    loggedAt: timestamp('logged_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [oneOf('job_log_step_valid', t.step, JOB_STEPS), oneOf('job_log_level_valid', t.level, LOG_LEVELS), index('job_logs_job').on(t.jobId)],
);

export const schedules = pgTable(
  'schedules',
  {
    kind: text('kind', { enum: SCHEDULE_KINDS }).primaryKey(),
    days: integer('days').notNull(),
    enabled: boolean('enabled').notNull(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull(),
    /** 点了“立即运行”的人，排上任务后清空 */
    requestedBy: text('requested_by'),
    /** 每次修改加 1 */
    revision: integer('revision').notNull().default(1),
  },
  (t) => [oneOf('schedule_kind_valid', t.kind, SCHEDULE_KINDS), check('schedule_days_valid', sql`${t.days} between 1 and 365`)],
);

/** 后台没有做成的，恢复后删除 */
export const backgroundProblems = pgTable(
  'background_problems',
  {
    kind: text('kind', { enum: BACKGROUND_KINDS }).primaryKey(),
    /** 原因；为空表示还没有开始做 */
    message: text('message'),
  },
  (t) => [oneOf('background_kind_valid', t.kind, BACKGROUND_KINDS)],
);

/** 公开源最近一次给出的法律状态。与记录不同的列入待查册，不改灯号 */
export const legalStatusChecks = pgTable('legal_status_checks', {
  docId: text('doc_id').primaryKey(),
  /** 第一次看到的状态；记录里没有写明公开源状态时，与它比 */
  first: text('first').notNull(),
  latest: text('latest').notNull(),
  /** 记录所依据的状态；没有变化时为空 */
  changedFrom: text('changed_from'),
  changedOn: date('changed_on'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 每次请求一行，只增不改 */
export const fetchAttempts = pgTable(
  'fetch_attempts',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    jobId: integer('job_id').notNull().references(() => ingestJobs.id),
    sourceId: integer('source_id').notNull().references(() => dataSources.id),
    publication: text('publication').notNull(),
    url: text('url').notNull(),
    ok: boolean('ok').notNull(),
    httpStatus: integer('http_status'),
    message: text('message'),
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('fetch_attempts_publication').on(t.publication)],
);

/** 原件索引。原件放在 raw/，不进 Git */
export const rawFiles = pgTable(
  'raw_files',
  {
    path: text('path').primaryKey(),
    publication: text('publication').notNull(),
    language: text('language').notNull(),
    sourceId: integer('source_id').notNull().references(() => dataSources.id),
    url: text('url').notNull(),
    sha256: text('sha256').notNull(),
    /** 从原件取出的内容的校验值；页面上无关的部分变了，它不变 */
    contentHash: text('content_hash').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    /** 最近一次抓取，内容仍与此相同 */
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('raw_files_publication').on(t.publication, t.language)],
);

/** 每个公开文本的 PDF 存在哪里。原件仍是 raw_files 里的网页，解析和拆解不用 PDF。path、problem 和 url 都为空的，是网页上没有 PDF 的链接；只有 url 的，是后来才有链接、还没有去取 */
export const patentPdfs = pgTable(
  'patent_pdfs',
  {
    publication: text('publication').primaryKey(),
    path: text('path'),
    sha256: text('sha256'),
    url: text('url'),
    /** 为什么没有取到 */
    problem: text('problem'),
    failures: integer('failures').notNull().default(0),
    /** 连不上存放 PDF 的网站。这时别的也取不到，都等到这个时间以后；不计入次数 */
    unreachable: boolean('unreachable').notNull().default(false),
    /** 没有取到的，这个时间以后再试 */
    nextTryAt: timestamp('next_try_at', { withTimezone: true }),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('patent_pdf_saved_or_not', sql`(${t.path} is null) = (${t.sha256} is null) and not (${t.path} is not null and ${t.problem} is not null)`)],
);

/** 等待重试的专利。以知识库为准，这里只记何时再试；没有记录的立即重试 */
export const pendingFetches = pgTable('pending_fetches', {
  publication: text('publication').primaryKey(),
  failures: integer('failures').notNull(),
  reason: text('reason').notNull(),
  triedAt: timestamp('tried_at', { withTimezone: true }).notNull(),
  nextTryAt: timestamp('next_try_at', { withTimezone: true }).notNull(),
});

/** 一处部位也定不下来的家族，还没有写入知识库，等平台负责人选定 */
export const unplacedFamilies = pgTable('unplaced_families', {
  familyId: text('family_id').primaryKey(),
  domainId: text('domain_id').notNull(),
  title: text('title').notNull(),
  /** 抓取时输入的公开号，选定部位后用它再抓一次 */
  request: text('request').notNull(),
  /** 为什么没有部位 */
  reason: text('reason').notNull(),
  /** 选部位时看的一条权利要求；没有取到的为空 */
  claim: jsonb('claim').$type<{ text: string; language: string }>(),
  publications: jsonb('publications').$type<string[]>().notNull(),
  heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 补标部位没有标成的家族和原因，标成后删去 */
export const labelFailures = pgTable('label_failures', {
  domainId: text('domain_id').notNull(),
  familyId: text('family_id').notNull(),
  /** 哪些部位没有标成；以后又增加了别的部位，原因不套用到它们上 */
  slots: jsonb('slots').$type<string[]>().notNull(),
  reason: text('reason').notNull(),
}, (t) => [primaryKey({ columns: [t.domainId, t.familyId] })]);

/**
 * 待处理的单条结论，以及全部处理记录。未取到原文、未拆解等异常由记录现查现列，不存在这里，处理时才记一行；
 * 单条结论没有通过检查时还没有写入知识库，先存在 draft 里等人处理
 */
export const reviewItems = pgTable(
  'review_items',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    /** 处理的是哪一条：专利编号、家族编号或设计知识编号；单条结论处理前为空，或是修改时预定的编号 */
    target: text('target'),
    title: text('title').notNull(),
    /** 为什么要处理 */
    reason: text('reason'),
    draft: jsonb('draft').$type<ConclusionDraft>(),
    /** 各国说法不一致的，照另几国的原文写好的结论；version 是写的时候草稿的校验值，草稿换了就不再用 */
    wordings: jsonb('wordings').$type<{ version: string; list: Wording[] }>(),
    /** 为空表示还没有处理 */
    action: text('action', { enum: REVIEW_ACTIONS }),
    /** 选定的类型、部位等 */
    detail: text('detail'),
    handledBy: text('handled_by'),
    handledOn: date('handled_on'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    oneOf('review_action_valid', t.action, REVIEW_ACTIONS),
    check('review_handled_complete', sql`(${t.action} is null) = (${t.handledBy} is null) and (${t.action} is null) = (${t.handledOn} is null)`),
    // 只有单条结论可以存着等处理，也只有它能修改或不收录
    check('review_open_needs_draft', sql`(${t.action} is not null or (${t.draft} is not null and ${t.reason} is not null)) and (${t.action} not in ('edited', 'dropped') or ${t.draft} is not null)`),
  ],
);

/**
 * 每次“发布更新”一行，版本号从 1 起递增；发布人和改动清单只供内部查看
 */
export const releases = pgTable('releases', {
  version: integer('version').primaryKey(),
  publishedBy: text('published_by').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check('release_version_positive', sql`${t.version} > 0`)]);

/** 攒着等发布的改动。没有写进知识库，否则会被自动发布带出去；version 为空表示待发布，撤回即删除 */
export const recordChanges = pgTable(
  'record_changes',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: text('kind', { enum: CHANGE_KINDS }).notNull(),
    target: text('target').notNull(),
    title: text('title').notNull(),
    payload: jsonb('payload').$type<ChangePayload[ChangeKind]>().notNull(),
    baseHash: text('base_hash').notNull(),
    proposedBy: text('proposed_by').notNull(),
    proposedOn: date('proposed_on').notNull(),
    version: integer('version').references(() => releases.version),
  },
  (t) => [
    oneOf('record_change_kind_valid', t.kind, CHANGE_KINDS),
    // 同一条的同一种改动最多一个待发布
    uniqueIndex('record_changes_pending').on(t.kind, t.target).where(sql`version is null`),
  ],
);

/** 一个文件改动前后的内容；null 表示没有这个文件 */
export interface FileChange { file: string; before: string | null; after: string | null }
/** 以前的版本把知识写在 records/ 的文件里，写文件前先在这里存下改动前后的内容，写完删掉。只在升级时用来还原写了一半的文件，见 wiki-compiler 的 open-library.ts */
export const recordsCommits = pgTable(
  'records_commits',
  {
    only: boolean('only').primaryKey().default(true),
    token: uuid('token').notNull().defaultRandom(),
    files: jsonb('files').$type<FileChange[]>().notNull(),
  },
  (t) => [check('records_commit_single', sql`${t.only}`)],
);

/** 大模型。密钥加密后保存，主密钥只在服务端环境变量里 */
export const modelSettings = pgTable(
  'model_settings',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull().unique('model_name_unique'),
    api: text('api', { enum: MODEL_APIS }).notNull(),
    url: text('url').notNull(),
    model: text('model').notNull(),
    /** 不用密钥的为空 */
    sealedKey: text('sealed_key'),
    /** 每次修改加 1 */
    revision: integer('revision').notNull().default(1),
  },
  (t) => [oneOf('model_api_valid', t.api, MODEL_APIS)],
);

/** 各处理步骤用哪个大模型；没有这一行就是未设置 */
export const modelSteps = pgTable(
  'model_steps',
  {
    step: text('step', { enum: MODEL_STEPS }).primaryKey(),
    modelId: integer('model_id').notNull().references(() => modelSettings.id, { onDelete: 'cascade' }),
  },
  (t) => [oneOf('model_step_valid', t.step, MODEL_STEPS)],
);

/** 归并零件名称时，两个名称是不是同一个零件。a、b 按字符先后 */
export const termVerdicts = pgTable(
  'term_verdicts',
  {
    domainId: text('domain_id').notNull(),
    a: text('a').notNull(),
    b: text('b').notNull(),
    verdict: text('verdict', { enum: TERM_VERDICTS }).notNull(),
    reason: text('reason').notNull(),
    /** 判断时用到它们的家族和文档；后来又有别的用到，就重新判断 */
    families: jsonb('families').$type<string[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.domainId, t.a, t.b] }), oneOf('term_verdict_valid', t.verdict, TERM_VERDICTS)],
);
/** 已经找过有没有相同名称的零件名称 */
export const scannedTerms = pgTable('scanned_terms', { domainId: text('domain_id').notNull(), name: text('name').notNull() }, (t) => [primaryKey({ columns: [t.domainId, t.name] })]);

/** 通过页面上传的文件或登记的外部出处。原件存在 raw/，不进 Git */
export const uploadedFiles = pgTable(
  'uploaded_files',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    /** 非专利来源的引用编号，如 REF-001；专利原件为空 */
    refId: text('ref_id').unique('uploaded_files_ref_id_unique'),
    domainId: text('domain_id').notNull(),
    kind: text('kind', { enum: UPLOAD_KINDS }).notNull(),
    /** 原始文件名；只登记链接时为空 */
    fileName: text('file_name'),
    /** 文件格式；只登记链接时为空 */
    format: text('format', { enum: UPLOAD_FORMATS }),
    /** 存入 raw/ 后的相对路径；只登记链接时为空 */
    path: text('path'),
    /** 文件内容 SHA-256，用于去重；只登记链接时为空 */
    sha256: text('sha256').unique('uploaded_files_sha256_unique'),
    /** 专利原件对应的公开号 */
    publication: text('publication'),
    title: text('title').notNull(),
    authorOrPublisher: text('author_or_publisher'),
    edition: text('edition'),
    url: text('url'),
    jobId: integer('job_id').references(() => ingestJobs.id),
    /** 出处已写入知识库。上传时记录正被占用的先记为否，由后台补登 */
    registered: boolean('registered').notNull().default(true),
    /** 论文、标准、手册拆出的结论已经发布或进入待处理的时间；与它们在同一个事务里写入 */
    processedAt: timestamp('processed_at', { withTimezone: true }),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    oneOf('uploaded_file_kind_valid', t.kind, UPLOAD_KINDS),
    oneOf('uploaded_file_format_valid', t.format, UPLOAD_FORMATS),
    index('uploaded_files_domain').on(t.domainId),
    index('uploaded_files_publication').on(t.publication),
  ],
);

/** 论文、标准、手册逐页的文字，供核对引文；仓库是公开的，全文只留在这里。HTML 和 TXT 没有页码，按章节和行切成几段 */
export const documentPages = pgTable(
  'document_pages',
  {
    uploadId: integer('upload_id').notNull().references(() => uploadedFiles.id),
    /** PDF 是文件的第几页，不是印在纸上的页码；其他格式是第几段 */
    no: integer('no').notNull(),
    /** HTML 所在章节的标题 */
    heading: text('heading'),
    /** HTML 和 TXT：这一段从全文第几行开始 */
    firstLine: integer('first_line'),
    state: text('state', { enum: PAGE_STATES }).notNull(),
    text: text('text').notNull(),
    /** 文字由模型从图片识别 */
    scanned: boolean('scanned').notNull().default(false),
    /** 为什么识别不清，或为什么没有处理 */
    problem: text('problem'),
    /** 文字页上有图片，其中的文字没有识别 */
    pictures: boolean('pictures').notNull().default(false),
    /** 已经拆成单条结论，重试时不再拆 */
    split: boolean('split').notNull().default(false),
    /** 现在这一步没有做成几次 */
    tries: integer('tries').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.uploadId, t.no] }), oneOf('document_page_state_valid', t.state, PAGE_STATES)],
);

/** 从文档拆出的单条结论，连同所依据的原文。发布的写入知识库，没有通过检查的另进 review_items */
export const documentConclusions = pgTable(
  'document_conclusions',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    uploadId: integer('upload_id').notNull().references(() => uploadedFiles.id),
    /** 引文开头所在的页；模型没有写明的为空 */
    pageNo: integer('page_no'),
    /** 由从第几页开始的那一批拆出 */
    batch: integer('batch').notNull(),
    record: jsonb('record').$type<ConclusionDraft['record']>().notNull(),
    /** measure 表示是对应措施的依据 */
    quotes: jsonb('quotes').$type<{ page: number; where: string; text: string; measure?: true }[]>().notNull(),
    language: text('language'),
    /** 没有通过检查的原因 */
    reason: text('reason'),
    /** 拆了几次，修改也算；最多 3 次 */
    attempts: integer('attempts').notNull(),
    /** 复核或核对的意见，等着据此修改 */
    objection: text('objection'),
    reviewed: boolean('reviewed').notNull().default(false),
    /** 复核用的是拆结论的同一个模型。记录的格式没有这一栏，只存在这里 */
    sameModel: boolean('same_model').notNull().default(false),
    /** 复核没有做成几次 */
    tries: integer('tries').notNull().default(0),
    /** 对应的标准用语；为空表示还没有对应 */
    terms: jsonb('terms').$type<Pick<StructureTerm, 'id' | 'kind' | 'name'>[]>(),
    /** 写文件以前预定，发布后就是它的编号 */
    recordId: text('record_id'),
    reviewItemId: integer('review_item_id').references(() => reviewItems.id),
    /** 重新处理时，复核认为与以前的哪一条（编号）意思相同；写入时用完即清空 */
    sameAs: integer('same_as'),
    /** 已经发布或进入待处理；重新处理时，写入以前不动它 */
    settled: boolean('settled').notNull().default(false),
  },
  (t) => [index('document_conclusions_upload').on(t.uploadId)],
);

/** 从哪些家族提炼设计知识，做到了哪里。没有这一行的家族（升级以前入库的）不自动提炼 */
export const knowledgeExtractions = pgTable('knowledge_extractions', {
  familyId: text('family_id').primaryKey(),
  /** 用哪一件的说明书；选定后只要还能用就不换，免得重做 */
  docId: text('doc_id'),
  /** 已经提炼过的各句的校验值。说明书更新后只做没有做过的句子 */
  done: jsonb('done').$type<string[]>().notNull().default([]),
  /** 始终没有做成而跳过的段落，再次要求提炼时重试 */
  gaps: jsonb('gaps').$type<{ sentences: string[]; text: string; problem: string }[]>().notNull().default([]),
  /** 各段没有做成过几次，以第一句的校验值为键 */
  tries: jsonb('tries').$type<Record<string, number>>().notNull().default({}),
  /** 已经写过或看过的规避参考：标准用语 → 当时各国比对结果的校验值 */
  compared: jsonb('compared').$type<Record<string, string>>().notNull().default({}),
  /** 上次提炼所依据内容的校验值。与现在的不同才自动再提炼，失败的不会一直重来 */
  tried: text('tried'),
});

/** 从专利提炼的单条结论，连同所依据的原文。各栏的含义与 document_conclusions 相同，另记以下几项 */
export const extractedConclusions = pgTable(
  'extracted_conclusions',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    familyId: text('family_id').notNull().references(() => knowledgeExtractions.familyId),
    /** 规避参考去掉的是哪条标准用语；取自说明书的为空 */
    term: text('term'),
    /** 由从说明书第几个字开始的那一段提炼 */
    batch: integer('batch').notNull(),
    record: jsonb('record').$type<ConclusionDraft['record']>().notNull(),
    quotes: jsonb('quotes').$type<{ page: number; where: string; text: string; measure?: true }[]>().notNull(),
    language: text('language'),
    reason: text('reason'),
    attempts: integer('attempts').notNull(),
    objection: text('objection'),
    reviewed: boolean('reviewed').notNull().default(false),
    sameModel: boolean('same_model').notNull().default(false),
    /** 同族其他国家的说明书里同一处是怎么写的；还没有对照过的为空，没有可对照的是空数组 */
    versions: jsonb('versions').$type<OtherVersion[]>(),
    tries: integer('tries').notNull().default(0),
    /** 所依据的说明书或比对结果的校验值 */
    basis: text('basis').notNull(),
    /** 发布后的编号；来源变了重新提炼时仍用它 */
    recordId: text('record_id'),
    /** 程序写入时的内容校验值。记录现在的内容与它不同，就是有人改过，不能覆盖 */
    writtenHash: text('written_hash'),
    /** 与已有的这一条相同，没有另建 */
    sameAs: text('same_as'),
    /** 为 same_as 那一条补充了哪些来源和引文。撤回时只删这些，原来就有的不动；没有补充的为空 */
    added: jsonb('added').$type<{ sources: string[]; quotes: SourceQuote[] }>(),
    /** 来源里现在没有它的依据，先收起；来源恢复后接着用，不重新提炼 */
    absent: boolean('absent').notNull().default(false),
    reviewItemId: integer('review_item_id').references(() => reviewItems.id, { onDelete: 'set null' }),
    settled: boolean('settled').notNull().default(false),
  },
  (t) => [index('extracted_conclusions_family').on(t.familyId)],
);
