// 数据库是知识的唯一依据：第一次启动时导入一次，以后不再读文件；导入、导出、修改历史和定期核对
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectionSchema, connect, type Db, getTodo, hasPgroonga, migrateAll, schema } from '@mech-design/server';
import { auditTables, commitRecords, importFiles, isOpened, loadLibrary, openLibrary, readLibrary, refreshTables, remove, runBackground, setKnowledge, withRecords, writeExport, type Changes } from '@mech-design/wiki-compiler';
import { openAtStart } from '../../scripts/open-at-start.ts';
import { Copy, DEMO, FAMILY, noSamples, REPO, SAMPLES } from '../library.ts';

const admin = connect();
const search = await hasPgroonga(admin.db);
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = Object.assign(new URL(process.env.DATABASE_URL!), { pathname: `/${name}` }).href;
const BASICS = `records/knowledge/basics.yaml`;
const US = `${FAMILY}/US90000001.yaml`;
const RECORD = 'DK-DEMO-001';
const { libraryRecords, libraryHistory, libraryState, designKnowledge, wikiPages } = schema;
let db: Db;
let close: () => Promise<void>;
/** 记录文件所在的目录；没有给它 db，改文件不会影响数据库 */
let copy: Copy;
let extra: string;
const place = () => ({ db, root: copy.root });
const records = async () => (await db.select().from(libraryRecords).orderBy(libraryRecords.kind, libraryRecords.id)).map(({ kind, id, content }) => JSON.stringify([kind, id, content]));
const revision = async () => (await db.select().from(libraryState))[0]?.revision;
const contentOf = async (id: string) => (await db.select().from(libraryRecords).where(eq(libraryRecords.id, id)))[0]?.content as any;
/** 在数据库里改一条设计知识的适用条件，相当于在门户上更正 */
const edit = (conditions: string, by = '甲') => withRecords(db, async (alive) => {
  const library = await loadLibrary(place());
  const found = library.knowledge.find((k) => k.record.record_id === RECORD)!;
  await commitRecords({ ...place(), alive }, library, setKnowledge(library, { ...found.record, conditions }), { by, words: { action: '发布', untouched: '没有变' } });
});
const editFile = (conditions: string) => copy.edit(BASICS, (d) => { d.knowledge.find((k: any) => k.record_id === RECORD).conditions = conditions; });

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url));
  await migrateAll(db, { withoutSearch: !search, collection: true });
});
beforeEach(async () => {
  copy = new Copy();
  extra = mkdtempSync(join(tmpdir(), 'mech-export-'));
  await db.execute(sql`truncate library_records, library_history, library_state, patent_documents, design_knowledge, wiki_pages cascade`);
});
afterEach(() => {
  vi.restoreAllMocks();
  copy.dispose();
  rmSync(extra, { recursive: true, force: true });
});
afterAll(async () => {
  await close();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

describe('启动', () => {
  it('第一次启动时导入一次；以后改了、删了文件再启动，数据库都不变', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await openAtStart(place())).toBe(true);
    expect(said.mock.calls.join()).toMatch(/第一次启动，已从文件导入：专利 5 件/);
    const before = await records();
    said.mockClear();
    editFile('文件里改过');
    expect(await openAtStart(place())).toBe(true);
    copy.remove(`records`);
    expect(await openAtStart(place())).toBe(true);
    expect([await records(), await revision(), said.mock.calls]).toEqual([before, 1, []]);
    await auditTables(place());
  });
  it('导入时逐条核对过，与文件内容相同；历史记下来自导入', async () => {
    await openLibrary(place());
    expect((await loadLibrary(place())).records).toEqual(readLibrary(copy.root).records);
    const history = await db.select().from(libraryHistory);
    expect(history).toHaveLength((await records()).length);
    expect(new Set(history.map((h) => `${h.action} ${h.revision}`))).toEqual(new Set(['导入 1']));
  });
  it('文件有不合格的不导入，也不能启动；改好后再启动就导入', async () => {
    const problem = vi.spyOn(console, 'error').mockImplementation(() => {});
    copy.edit(US, (d) => { d.total_claims_count = 99; });
    expect(await openAtStart(place())).toBe(false);
    expect(problem.mock.calls.join()).toContain('记录文件有 1 处不合格，没有导入');
    expect([await isOpened(db), await records()]).toEqual([false, []]);
    copy.edit(US, (d) => { d.total_claims_count = 5; });
    expect(await openLibrary(place())).not.toBeNull();
  });
  it('程序的规则变了：启动时按记录重新整理查询用的内容，记录和历史不动', async () => {
    await openLibrary(place());
    const [before, history] = [await records(), await db.$count(libraryHistory)];
    await db.update(libraryState).set({ rules: '以前的版本' });
    await db.delete(wikiPages);
    await db.update(designKnowledge).set({ conditions: '不对' });
    await openLibrary(place());
    await auditTables(place());
    expect([await records(), await db.$count(libraryHistory)]).toEqual([before, history]);
    expect(await refreshTables(place())).toBe(false);
  });
});

describe('修改历史', () => {
  it('每次改动记下前后内容、谁改的；没有变化的不记；删除也记', async () => {
    await openLibrary(place());
    await db.delete(libraryHistory);
    const old = await contentOf(RECORD);
    await edit('条件一');
    await edit('条件一');
    await edit('条件二', '乙');
    await withRecords(db, async (alive) => {
      const library = await loadLibrary(place());
      const changes: Changes = new Map();
      remove(changes, library, 'knowledge', 'ST-DEMO-003');
      await commitRecords({ ...place(), alive }, library, changes, { words: { action: '删除', untouched: '没有变' } });
    });
    const rows = await db.select().from(libraryHistory).orderBy(libraryHistory.id);
    expect(rows.map((r) => [r.kind, r.action, r.by, (r.content as any)?.conditions ?? null])).toEqual([
      ['knowledge', '发布', '甲', '条件一'], ['knowledge', '发布', '乙', '条件二'], ['knowledge', '删除', null, null],
    ]);
    expect(rows.map((r) => r.revision)).toEqual([2, 3, 4]);
    expect(rows[2]!.content).toBeNull();
    expect((rows[0]!.content as any).statement).toBe(old.statement);
    await auditTables(place());
  });
});

describe('定期核对', () => {
  it('查询用的内容与记录不一致时列入待办，重新启动后整理好，待办随之去掉', async () => {
    await openLibrary(place());
    const options = { ...place(), split: { secret: undefined } };
    const todo = async () => (await getTodo(db)).background.map((b) => b.message).join();
    expect(await runBackground(options, 'library')).toBe(true);
    await db.update(designKnowledge).set({ conditions: '不对' }).where(eq(designKnowledge.recordId, RECORD));
    expect(await runBackground(options, 'library')).toBe(false);
    expect(await todo()).toContain('设计知识的查询内容与记录不一致');
    await openLibrary(place());
    expect(await runBackground(options, 'library')).toBe(true);
    expect(await todo()).toBe('');
  });
});

describe('导入文件', () => {
  beforeEach(async () => { await openLibrary(place()); });
  const from = () => copy.root;
  it('只有文件改过的更新，新的加上；文件里没有的不删', async () => {
    editFile('文件里改过');
    copy.edit(BASICS, (d) => { d.knowledge.push({ ...d.knowledge[1], record_id: 'DK-DEMO-009' }); }).remove(`records/knowledge/structures.yaml`);
    const found = await importFiles(place(), from(), { by: '甲' });
    expect({ ...found, added: found.added.map((r) => r.id), updated: found.updated.map((r) => r.id) }).toMatchObject({ imported: true, added: ['DK-DEMO-009'], updated: [RECORD], conflicts: [], newer: 0, missing: 3 });
    expect([(await contentOf(RECORD)).conditions, Boolean(await contentOf('ST-DEMO-001'))]).toEqual(['文件里改过', true]);
    await auditTables(place());
  });
  it('文件没有变、数据库里改过的，留数据库里的', async () => {
    await edit('门户上改过');
    expect(await importFiles(place(), from())).toMatchObject({ imported: true, newer: 1, updated: [] });
    expect((await contentOf(RECORD)).conditions).toBe('门户上改过');
  });
  it('两边都改过的列为冲突，一条也不导入；指明以文件为准才覆盖', async () => {
    await edit('门户上改过');
    editFile('文件里改过');
    copy.edit(BASICS, (d) => { d.knowledge.push({ ...d.knowledge[1], record_id: 'DK-DEMO-009' }); });
    const found = await importFiles(place(), from());
    expect([found.imported, found.conflicts.map((r) => r.id)]).toEqual([false, [RECORD]]);
    expect([(await contentOf(RECORD)).conditions, await contentOf('DK-DEMO-009')]).toEqual(['门户上改过', undefined]);
    expect((await importFiles(place(), from(), { overwrite: true })).imported).toBe(true);
    expect((await contentOf(RECORD)).conditions).toBe('文件里改过');
  });
  describe('标准用语按条比较', () => {
    const terms = async () => Object.fromEntries((await contentOf('vocabulary')).structure_terms.map((t: any) => [t.id, t]));
    /** 在数据库里改用语，相当于归并等 */
    const change = (id: string, more: object) => withRecords(db, async (alive) => {
      const library = await loadLibrary(place());
      const [key, record] = [...library.records].find(([, r]) => r.kind === 'vocabulary')!;
      const content = structuredClone(record.content) as any;
      Object.assign(content.structure_terms.find((t: any) => t.id === id), more);
      await commitRecords({ ...place(), alive }, library, new Map([[key, { ...record, content }]]), { words: { action: '归并', untouched: '没有变' } });
    });
    const rename = (id: string, name: string) => copy.edit('vocabulary.yaml', (d) => { d.structure_terms.find((t: any) => t.id === id).name = name; });
    beforeEach(async () => {
      copy.edit('vocabulary.yaml', (d) => { d.structure_terms.push({ id: 'pin_rod', kind: '零件', name: '销杆', key: true, candidate: true }); });
      await importFiles(place(), from());
      await change('pin_rod', { same_as: 'plain_pin' });
    });
    it('文件里改一条后，同一份文件连续导入两次，不撤销数据库里做过的归并', async () => {
      rename('two_leaves', '两片合页片');
      for (let n = 0; n < 3; n++) {
        expect(await importFiles(place(), from())).toMatchObject({ imported: true, conflicts: [], updated: n ? [] : [expect.anything()] });
        expect(await terms()).toMatchObject({ two_leaves: { name: '两片合页片' }, pin_rod: { same_as: 'plain_pin' } });
      }
    });
    it('导入过以后，同一条两边又都改过的仍列为冲突', async () => {
      rename('two_leaves', '两片合页片');
      await importFiles(place(), from());
      rename('pin_rod', '销棒');
      expect(await importFiles(place(), from())).toMatchObject({ imported: false });
      expect((await terms()).pin_rod).toMatchObject({ name: '销杆', same_as: 'plain_pin' });
    });
  });
  it('故意写错的文件和空目录都不导入', async () => {
    const before = await records();
    copy.edit(US, (d) => { d.total_claims_count = 99; });
    await expect(importFiles(place(), from())).rejects.toThrow('不合格');
    copy.write(US, 'a: [');
    await expect(importFiles(place(), from())).rejects.toThrow('不合格，没有导入');
    await expect(importFiles(place(), extra)).rejects.toThrow('没有记录文件');
    expect(await records()).toEqual(before);
  });
});

describe('导出', () => {
  it.each([['虚构品类', DEMO], ...(noSamples ? [] : [['真实样板', SAMPLES]])])('%s：导出再读回，与数据库逐条相同', async (_, source) => {
    const root = mkdtempSync(join(tmpdir(), 'mech-empty-'));
    try {
      await openLibrary({ db, root }, source);
      const library = await loadLibrary({ db, root });
      writeExport(library, extra);
      expect(readLibrary(extra).issues.filter((i) => i.level === 'error')).toEqual([]);
      expect(readLibrary(extra).records).toEqual(library.records);
      expect(() => writeExport(library, extra)).toThrow('已有内容，没有导出');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('命令：导入、再导入、导出、冲突', async () => {
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [join(REPO, 'packages/wiki-compiler/src/cli.ts'), ...args], { cwd: copy.root, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url } });
      return `${r.status} ${r.stdout}${r.stderr}`;
    };
    for (const command of ['check', 'import']) expect(run(command)).toMatch(/^1 找不到 .*private\/samples。真实样板不在仓库里/);
    expect(run('check', join(copy.root, '没有这个目录'))).toMatch(/^1 找不到 /);
    const empty = mkdtempSync(join(tmpdir(), 'mech-empty-'));
    try {
      for (const command of ['check', 'import']) expect(run(command, empty)).toMatch(/^1 .*里没有记录文件/);
      expect(await isOpened(db)).toBe(false);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    expect(run('check', copy.root)).toMatch(/^0 [^]*错误 0/);
    expect(run('import', copy.root)).toMatch(/^0 [^]*已导入：1 个家族、5 件专利/);
    expect(run('import', copy.root)).toMatch(/^0 [^]*新增 0 条，更新 0 条/);
    await edit('门户上改过');
    editFile('文件里改过');
    expect(run('import', copy.root)).toMatch(new RegExp(`^1 [^]*没有导入：这 1 条[^]*knowledge ${RECORD}`));
    expect(run('export', extra)).toMatch(/^0 [^]*已导出到/);
    expect(readLibrary(extra).knowledge.find((k) => k.record.record_id === RECORD)!.record.conditions).toBe('门户上改过');
    expect(run('import', copy.root, '--overwrite')).toMatch(/^0 [^]*更新 1 条/);
    expect(run('export')).toMatch(/^1 用法/);
  });
});
