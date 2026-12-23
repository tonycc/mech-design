import { type DataSourceInput, SOURCE_KINDS, SOURCE_METHODS, SOURCE_STATES } from '@mech-design/shared';
import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { oneOf } from './one-of.ts';

// 产品方采集环境的表，不随产品发布，也不进客户数据库；迁移单独放在 migrations/collection

export const dataSources = pgTable(
  'data_sources',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull().unique('data_source_name_unique'),
    kind: text('kind', { enum: SOURCE_KINDS }).notNull(),
    region: text('region').notNull(),
    url: text('url').notNull(),
    uses: jsonb('uses').$type<DataSourceInput['uses']>().notNull(),
    method: text('method', { enum: SOURCE_METHODS }).notNull(),
    intervalSeconds: integer('interval_seconds'),
    retries: integer('retries'),
    /** 环境变量的名称，不是密钥 */
    keyVariable: text('key_variable'),
    state: text('state', { enum: SOURCE_STATES }).notNull(),
    /** 每次修改加 1 */
    revision: integer('revision').notNull().default(1),
  },
  (t) => [
    oneOf('data_source_kind_valid', t.kind, SOURCE_KINDS),
    oneOf('data_source_method_valid', t.method, SOURCE_METHODS),
    oneOf('data_source_state_valid', t.state, SOURCE_STATES),
    check('data_source_key_is_variable_name', sql`${t.keyVariable} ~ '^SOURCE_KEY_[A-Z0-9_]+$'`),
    check('data_source_fetch_needs_limits', sql`not (${t.uses} ? 'fetch') or (${t.method} in ('by_number', 'api') and ${t.url} <> '' and ${t.intervalSeconds} >= 1 and ${t.intervalSeconds} is not null and ${t.retries} between 0 and 10 and ${t.retries} is not null)`),
  ],
);
