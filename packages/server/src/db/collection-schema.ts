import { MODEL_APIS, MODEL_STEPS, SOURCE_STATES } from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { oneOf } from './one-of.ts';

// 产品方采集环境的表，不随产品发布，也不进客户数据库；迁移单独放在 migrations/collection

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

export const JOB_STATES = ['running', 'done', 'needs_slots', 'failed', 'interrupted'] as const;

/** 每次抓取一行 */
export const ingestJobs = pgTable(
  'ingest_jobs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    /** 输入的专利号；自动重试时为家族编号 */
    request: text('request').notNull(),
    retry: boolean('retry').notNull(),
    state: text('state', { enum: JOB_STATES }).notNull(),
    familyId: text('family_id'),
    /** 结果说明，逐条列出 */
    notes: jsonb('notes').$type<string[]>().notNull().default([]),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [oneOf('ingest_job_state_valid', t.state, JOB_STATES)],
);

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

/** 等待重试的专利。以 records/ 为准，这里只记何时再试；没有记录的立即重试 */
export const pendingFetches = pgTable('pending_fetches', {
  publication: text('publication').primaryKey(),
  failures: integer('failures').notNull(),
  reason: text('reason').notNull(),
  triedAt: timestamp('tried_at', { withTimezone: true }).notNull(),
  nextTryAt: timestamp('next_try_at', { withTimezone: true }).notNull(),
});

/** 一处部位也定不下来的家族，还没有写入 records/，等平台负责人选定 */
export const unplacedFamilies = pgTable('unplaced_families', {
  familyId: text('family_id').primaryKey(),
  domainId: text('domain_id').notNull(),
  title: text('title').notNull(),
  /** 抓取时输入的公开号，选定部位后用它再抓一次 */
  request: text('request').notNull(),
  /** 为什么没有部位 */
  reason: text('reason').notNull(),
  publications: jsonb('publications').$type<string[]>().notNull(),
  heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
});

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
