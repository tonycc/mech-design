import { sql } from 'drizzle-orm';
import { bigserial, check, index, integer, json, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { oneOf } from './one-of.ts';

export const RECORD_KINDS = ['domain', 'family', 'patent', 'text', 'knowledge', 'reference', 'coverage'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

/**
 * 知识的正本，每条记录一行；内容与导出的文件里写的相同，格式见 shared。查询用的各表都由它整理得出。
 * 只由 wiki-compiler 的 record-store.ts 写入。用 json 而不用 jsonb：jsonb 会重排各栏，核对用的校验值与先后有关
 */
export const libraryRecords = pgTable(
  'library_records',
  {
    kind: text('kind', { enum: RECORD_KINDS }).notNull(),
    /** 编号；采集记录用“品类/部位/国家” */
    id: text('id').notNull(),
    domainId: text('domain_id').notNull(),
    content: json('content').$type<object>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.id] }), oneOf('library_record_kind_valid', t.kind, RECORD_KINDS)],
);

/** 每次改动后的内容，只增不改。改动前的内容是同一条的上一行 */
export const libraryHistory = pgTable(
  'library_history',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** 同一次写入的各条相同 */
    revision: integer('revision').notNull(),
    kind: text('kind', { enum: RECORD_KINDS }).notNull(),
    recordId: text('record_id').notNull(),
    domainId: text('domain_id').notNull(),
    /** 为空表示删除 */
    content: json('content').$type<object>(),
    /** 在做什么，如“发布”“拆解” */
    action: text('action').notNull(),
    /** 操作人；程序自动做的为空 */
    by: text('by'),
    /** 由哪个任务写入。任务记录会清理，所以不设外键 */
    jobId: integer('job_id'),
    /** 随哪一版发布 */
    version: integer('version'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('library_history_record').on(t.kind, t.recordId, t.id), oneOf('library_history_kind_valid', t.kind, RECORD_KINDS)],
);

/** 只有一行。没有这一行的，是还没有把 records/ 里的文件导入数据库的旧系统，或刚建好的空库 */
export const libraryState = pgTable('library_state', {
  id: integer('id').primaryKey().default(1),
  /** 每写入一次加一，用来认出其间有没有别的改动 */
  revision: integer('revision').notNull(),
  /** 查询用的各表是按哪一版规则整理的；规则变了，启动时重新整理 */
  rules: text('rules').notNull(),
  /** 上次在页面上导出全部记录 */
  exportedAt: timestamp('exported_at', { withTimezone: true }),
  exportedBy: text('exported_by'),
}, (t) => [check('library_state_single', sql`${t.id} = 1`)]);
