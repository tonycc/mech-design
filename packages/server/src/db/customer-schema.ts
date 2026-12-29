import { MCP_OUTCOMES, REPORT_STATUSES, REPORT_TARGETS, ROLES, STATUS_LIGHTS } from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import { type AnyPgColumn, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { oneOf } from './one-of.ts';

// 客户自己的数据：导入知识时不读也不写这些表，也不加指向知识表的外键，知识库删掉某件专利后这里照样保留

const OVERRIDE_KINDS = ['knowledge_disabled'] as const;

const filled = (name: string, column: AnyPgColumn) => check(name, sql`btrim(${column}) <> ''`);

/** 门户账号；password_hash 只存加盐的校验值，角色的权限见 shared 的 account.ts */
export const users = pgTable(
  'users',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    username: text('username').notNull().unique(),
    displayName: text('display_name').notNull(),
    role: text('role', { enum: ROLES }).notNull(),
    passwordHash: text('password_hash').notNull(),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [filled('user_username_filled', t.username), filled('user_display_name_filled', t.displayName), filled('user_role_filled', t.role), oneOf('user_role_valid', t.role, ROLES)],
);

/** 登录会话；只存令牌的校验值。停用账号或重设密码时删除 */
export const userSessions = pgTable(
  'user_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('user_sessions_user').on(t.userId)],
);

/** 第三方工具用的令牌，见 mcp-tokens.ts；只存校验值。停用后保留，调用记录还要用到名称 */
export const mcpTokens = pgTable(
  'mcp_tokens',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('mcp_tokens_user').on(t.userId), filled('mcp_token_name_filled', t.name)],
);

/** 第三方工具的调用记录：只记时间、工具、参数和结果，不记对话。arguments 为空的是没有执行、参数又过长的 */
export const mcpCalls = pgTable(
  'mcp_calls',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    tokenId: integer('token_id').notNull().references(() => mcpTokens.id, { onDelete: 'cascade' }),
    calledAt: timestamp('called_at', { withTimezone: true }).notNull().defaultNow(),
    tool: text('tool').notNull(),
    arguments: jsonb('arguments').$type<unknown>(),
    outcome: text('outcome', { enum: MCP_OUTCOMES }).notNull(),
  },
  (t) => [index('mcp_calls_time').on(t.calledAt), index('mcp_calls_token').on(t.tokenId), oneOf('mcp_call_outcome_valid', t.outcome, MCP_OUTCOMES)],
);

/** 门户上报告的错误，见 reports.ts。报告人、处理人和日期都由服务端填写 */
export const errorReports = pgTable(
  'error_reports',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    targetType: text('target_type', { enum: REPORT_TARGETS }).notNull(),
    targetId: text('target_id').notNull(),
    /** 报告时那条内容的校验值，用来判断后来是否已经改过 */
    targetHash: text('target_hash'),
    domainId: text('domain_id'),
    description: text('description').notNull(),
    reportedBy: text('reported_by').notNull(),
    reportedOn: date('reported_on').notNull(),
    /** 在 Agent 里报的，记下所用令牌的名称；在门户上报的为空 */
    reportedVia: text('reported_via'),
    status: text('status', { enum: REPORT_STATUSES }).notNull(),
    resolutionNote: text('resolution_note'),
    resolvedBy: text('resolved_by'),
    resolvedOn: date('resolved_on'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    filled('error_report_target_type_filled', t.targetType),
    filled('error_report_target_id_filled', t.targetId),
    filled('error_report_description_filled', t.description),
    filled('error_report_reported_by_filled', t.reportedBy),
    filled('error_report_status_filled', t.status),
    oneOf('error_report_status_valid', t.status, REPORT_STATUSES),
    // 待处理的没有处理结果，处理过的三项都有
    check('error_report_resolution_complete', sql`num_nonnulls(${t.resolutionNote}, ${t.resolvedBy}, ${t.resolvedOn}) = case when ${t.status} = 'open' then 0 else 3 end`),
  ],
);

/** 客户自行查册的结论，每个“专利 × 国家”一条，只对本客户生效 */
export const customerRegisterChecks = pgTable(
  'customer_register_checks',
  {
    docId: text('doc_id').notNull(),
    country: text('country').notNull(),
    statusLight: text('status_light', { enum: STATUS_LIGHTS }).notNull(),
    registerName: text('register_name').notNull(),
    queryRef: text('query_ref').notNull(),
    checkedBy: text('checked_by').notNull(),
    checkedOn: date('checked_on').notNull(),
    note: text('note'),
    /** 登记或修改时这件专利的全部公开号，用来判断后来有没有新的公开文本。以前登记的没有记，为空 */
    publications: jsonb('publications').$type<string[]>(),
    /** 按数据库的原文读出，不转成日期：核对有没有被别人改过时，毫秒以下也要相同 */
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.docId, t.country] }),
    oneOf('customer_check_light_valid', t.statusLight, STATUS_LIGHTS),
    filled('customer_check_register_filled', t.registerName),
    filled('customer_check_query_filled', t.queryRef),
    filled('customer_check_checker_filled', t.checkedBy),
  ],
);

/** 客户对领域包默认规则的调整。目前只有停用设计知识一种，恢复即删除；目标权重等以后再加 */
export const domainOverrides = pgTable(
  'domain_overrides',
  {
    kind: text('kind', { enum: OVERRIDE_KINDS }).notNull(),
    targetId: text('target_id').notNull(),
    domainId: text('domain_id').notNull(),
    setBy: text('set_by').notNull(),
    setOn: date('set_on').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.targetId] }),
    oneOf('override_kind_valid', t.kind, OVERRIDE_KINDS),
    filled('override_target_filled', t.targetId),
    filled('override_set_by_filled', t.setBy),
  ],
);

/** 新装系统的首次配置，只有一行。没有这一行的（开发环境、以前装的）不用配置 */
export const setupState = pgTable('setup_state', {
  id: integer('id').primaryKey().default(1),
  /** 初始化码的校验值；建好第一个平台负责人账号后清空 */
  codeHash: text('code_hash'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => [check('setup_state_single', sql`${t.id} = 1`)]);
