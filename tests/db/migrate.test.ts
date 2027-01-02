import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { appliedMigrations, connect, type Db, hasPgroonga, isTooOld, migrateAll } from '@mech-design/server';
import { REPO } from '../library.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${name}` }).href;
let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url));
});
afterAll(async () => {
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

/** 只更新到 until 以前 */
async function migrateBefore(set: 'tables' | 'collection', until: string) {
  const folder = mkdtempSync(join(tmpdir(), 'mech-migrations-'));
  try {
    cpSync(join(REPO, 'packages/server/migrations', set), folder, { recursive: true });
    const journal = join(folder, 'meta/_journal.json');
    const data = JSON.parse(readFileSync(journal, 'utf8')) as { entries: { tag: string }[] };
    data.entries.length = data.entries.findIndex((e) => e.tag === until);
    writeFileSync(journal, JSON.stringify(data));
    await migrate(db, { migrationsFolder: folder, migrationsTable: `migrations_${set}` });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

it('第一次建表中途断了，只留下空的迁移记录表：不当作旧版本，接着建', async () => {
  await db.execute(sql`create schema drizzle`);
  await db.execute(sql`create table drizzle.migrations_tables (id serial primary key, hash text not null, created_at bigint)`);
  const applied = await appliedMigrations(db);
  expect([applied, isTooOld(applied)]).toEqual([{}, false]);
  // 旧版本的记录仍认得出
  expect(isTooOld({ tables: 1 })).toBe(true);
});

it('本机更新到不分品类和部位：知识和采集数据清空，账号、令牌、数据源、定期任务和大模型设置原样保留', async () => {
  await migrateBefore('tables', '0020_remove-categories');
  await migrateBefore('collection', '0027_remove-categories');
  await db.execute(sql.raw(`
    insert into users (username, display_name, role, password_hash) values ('a', '甲', 'platform_lead', 'x');
    insert into mcp_tokens (user_id, name, token_hash) values (1, '示例', 'h');
    insert into mcp_calls (token_id, tool, arguments, outcome) values (1, 't', '{}', 'ok');
    insert into data_sources (name, url, interval_seconds, retries, state) values ('示例专利站', 'https://patents.example.test/', 7, 2, 'enabled') on conflict do nothing;
    insert into schedules (kind, days, enabled, next_run_at) values ('status', 30, false, now()) on conflict (kind) do update set days = 30;
    insert into model_settings (name, api, url, model, sealed_key) values ('甲', 'openai', 'https://llm.example.test/v1', 'a', 's'), ('乙', 'openai', 'https://llm.example.test/v1', 'b', 's');
    insert into model_steps (step, model_id) values ('split', 1), ('review', 2), ('slots', 1);
    insert into library_state (revision, rules) values (5, 'x') on conflict (id) do update set revision = 5;
    insert into library_records (kind, id, domain_id, content) values ('domain', 'demo', 'demo', '{}');
    insert into library_history (revision, kind, record_id, domain_id, content, action) values (5, 'domain', 'demo', 'demo', '{}', '导入');
    insert into error_reports (target_type, target_id, domain_id, description, reported_by, reported_on, status) values ('patent', 'P', 'demo', '示例', '甲', '2026-12-23', 'open');
    insert into domain_overrides (kind, target_id, domain_id, set_by, set_on) values ('knowledge_disabled', 'K', 'demo', '甲', '2026-12-23');
    insert into customer_register_checks (doc_id, country, status_light, register_name, query_ref, checked_by, checked_on) values ('P', 'US', 'WHITE', '示例', '1', '甲', '2026-12-23');
    insert into ingest_jobs (kind, request, state, step) values ('label', 'demo', 'failed', 'place');
    insert into uploaded_files (ref_id, domain_id, kind, title, sha256) values ('REF-001', 'demo', 'handbook', '示例', 'same');
    insert into review_items (title, reason, draft) values ('示例', '没有写明部位', '{}');`));
  const kept = ['users', 'mcp_tokens', 'mcp_calls', 'data_sources', 'schedules', 'model_settings'];
  const all = async () => Object.fromEntries(await Promise.all(kept.map(async (t) => [t, (await db.execute(sql`select * from ${sql.identifier(t)} order by 1`)).rows])));
  const before = await all();
  for (const t of kept) expect(before[t], t).not.toEqual([]);
  expect(isTooOld(await appliedMigrations(db))).toBe(true);

  await migrateAll(db, { withoutSearch: !(await hasPgroonga(admin.db)), collection: true });
  expect(isTooOld(await appliedMigrations(db))).toBe(false);
  expect(await all()).toEqual(before);
  // 写摘要和复核摘要沿用拆解和复核的模型
  expect((await db.execute(sql`select step, model_id from model_steps order by step`)).rows).toEqual([{ step: 'review', model_id: 2 }, { step: 'split', model_id: 1 }, { step: 'summary', model_id: 1 }, { step: 'summary_review', model_id: 2 }]);
  const { rows: tables } = await db.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public'`);
  const filled: string[] = [];
  for (const t of tables) if ((await db.execute(sql`select 1 from ${sql.identifier(t.name)} limit 1`)).rowCount) filled.push(t.name);
  // library_state 留着，启动时才不会再导入本机的记录文件
  expect(filled.sort()).toEqual([...kept, 'library_state', 'model_steps'].sort());
  const { rows: columns } = await db.execute(sql`select table_name, column_name from information_schema.columns where table_schema = 'public' and (column_name like '%slot%' or column_name like '%domain%')`);
  expect(columns).toEqual([]);
});
