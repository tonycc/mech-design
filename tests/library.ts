import { cpSync, existsSync, globSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { type Db, schema } from '@mech-design/server';
import { auditTables } from '../packages/wiki-compiler/src/audit-tables.ts';
import { errorsIn } from '../packages/wiki-compiler/src/build-library.ts';
import { loadLibrary, replaceLibrary } from '../packages/wiki-compiler/src/commit-records.ts';
import { type Library, readLibrary } from '../packages/wiki-compiler/src/library.ts';
import { writeWhole } from '../packages/wiki-compiler/src/sources/page-fetcher.ts';
import { exportFiles } from '../packages/wiki-compiler/src/transfer-files.ts';

export const REPO = fileURLToPath(new URL('..', import.meta.url));
/** 真实样板只在本机有，不进 Git；没有时跳过用到它的测试 */
export const SAMPLES = join(REPO, 'private/samples');
export const noSamples = !existsSync(SAMPLES);
export const DEMO = fileURLToPath(new URL('./fixtures/library', import.meta.url));
export const VOCABULARY_FILE = 'vocabulary.yaml';
export const KNOWLEDGE_DIR = 'records/knowledge';
export const FAMILY = 'records/patents/FAM-DEMO';

/** 存进数据库的内容在文件里的位置 */
const RECORDS = /^(vocabulary\.yaml|records(\/|$))/;
const RECORD_FILES = ['vocabulary.yaml', 'records/**/*.{yaml,json}'];
const read = (path: string) => parse(readFileSync(path, 'utf8'));

/**
 * 复制一份虚构知识库，供测试改坏。
 * 给了 db 时以数据库为准：测试改的文件在程序下次读写数据库前存进去，程序改了记录后文件随之更新，看文件就是看数据库里的内容。
 * 这些文件不放在程序拿到的 root 里，程序读写 records/ 会出错。
 */
export class Copy {
  /** 记录文件 */
  readonly files = mkdtempSync(join(tmpdir(), 'mech-library-'));
  /** 交给程序的目录：没有 db 时就是 files，有 db 时只有原件等，没有记录 */
  readonly root: string;
  private readonly db: Db | undefined;
  private readonly transaction: Db['transaction'] | undefined;
  /** 上次与数据库一致时的样子，与现在不同就是测试改过 */
  private seen = '';
  private fresh = true;
  private revision = 0;
  constructor(db?: Db, from = DEMO) {
    cpSync(from, this.files, { recursive: true });
    this.db = db;
    this.root = db ? mkdtempSync(join(tmpdir(), 'mech-sources-')) : this.files;
    if (!db) return;
    cpSync(DEMO, this.root, { recursive: true, filter: (from) => !/\/(records|vocabulary\.yaml)$/.test(from) });
    this.transaction = db.transaction;
    db.transaction = (async (...args: Parameters<Db['transaction']>) => {
      if (this.edited()) await this.save();
      try {
        return await this.transaction!.apply(db, args);
      } finally {
        await this.pull().catch(() => {});
      }
    }) as Db['transaction'];
  }
  private look(): string {
    return globSync([...RECORD_FILES, 'records/**/*'], { cwd: this.files }).map((f) => { const { mtimeMs, size } = statSync(join(this.files, f)); return `${f} ${mtimeMs} ${size}`; }).join('\n');
  }
  private edited(): boolean {
    return this.look() !== this.seen;
  }
  path(file: string): string {
    return join(RECORDS.test(file) ? this.files : this.root, file);
  }
  edit(file: string, change: (data: any) => void): this {
    const path = this.path(file);
    const data = read(path);
    change(data);
    return this.write(file, file.endsWith('.json') ? JSON.stringify(data) : stringify(data));
  }
  write(file: string, content: string): this {
    writeFileSync(this.path(file), content);
    return this;
  }
  remove(file: string): this {
    rmSync(this.path(file), { recursive: true });
    return this;
  }
  library(): Library {
    return readLibrary(this.files);
  }
  /** 把文件存进数据库。不合格的也存，相当于以前的版本留下的 */
  async save(): Promise<void> {
    const db = Object.create(this.db!, { transaction: { value: this.transaction!.bind(this.db!) } }) as Db;
    this.seen = this.look();
    const library = { ...this.library(), root: this.root };
    if (this.fresh) await db.execute(sql`truncate library_records, library_history, library_state`);
    this.fresh = false;
    if (errorsIn(library).length) {
      await db.transaction(async (tx) => {
        await tx.delete(schema.libraryRecords);
        await tx.insert(schema.libraryRecords).values([...library.records.values()]);
        await tx.insert(schema.libraryState).values({ revision: 1, rules: '' }).onConflictDoUpdate({ target: schema.libraryState.id, set: { revision: sql`${schema.libraryState.revision} + 1` } });
      });
    } else await replaceLibrary(db, library, { action: '测试' });
    this.revision = (await db.select().from(schema.libraryState))[0]!.revision;
  }
  /** 数据库里的记录改过时，更新文件；内容没有变的文件不动 */
  async pull(): Promise<void> {
    const db = Object.create(this.db!, { transaction: { value: this.transaction!.bind(this.db!) } }) as Db;
    const [state] = await db.select().from(schema.libraryState);
    if (!state || state.revision === this.revision) return;
    const files = this.keepPlaces(exportFiles(await loadLibrary({ db, root: this.root })), await this.origins(db));
    for (const file of globSync(RECORD_FILES, { cwd: this.files })) if (!files.has(file)) rmSync(join(this.files, file));
    for (const dir of globSync(['records/patents/*'], { cwd: this.files })) if (![...files.keys()].some((f) => f.startsWith(`${dir}/`))) rmSync(join(this.files, dir), { recursive: true });
    for (const [file, content] of files) {
      const path = join(this.files, file);
      if (!existsSync(path) || !isDeepStrictEqual(read(path), parse(content))) writeWhole(path, content);
    }
    this.revision = state.revision;
    this.seen = this.look();
  }
  /** 每条设计知识是由哪个任务写入的 */
  private async origins(db: Db): Promise<Map<string, { kind: string; request: string }>> {
    const { rows } = await db.execute<{ id: string; kind: string; request: string }>(sql`select distinct on (h.record_id) h.record_id as id, j.kind, j.request
      from library_history h join ingest_jobs j on j.id = h.job_id where h.kind = 'knowledge' order by h.record_id, h.id`).catch(() => ({ rows: [] }));
    return new Map(rows.map((r) => [r.id, r]));
  }
  /** 设计知识和出处仍写在原来的文件里；新的，提炼的每个家族一份，上传的每个出处一份，其余在 manual.yaml */
  private keepPlaces(files: Map<string, string>, origins: Map<string, { kind: string; request: string }>): Map<string, string> {
    const lists = ['references', 'knowledge'] as const;
    const idOf = (x: any): string => x.record_id ?? x.ref_id;
    const isList = (file: string) => file.startsWith('records/knowledge/');
    const now = globSync(RECORD_FILES, { cwd: this.files }).filter(isList);
    const places = new Map<string, string>(now.flatMap((file) => { try { return lists.flatMap((k) => (read(join(this.files, file))?.[k] ?? []).map((x: any) => [idOf(x) as string, file] as const)); } catch { return []; } }));
    const merged = new Map<string, Record<string, object[]>>(now.map((file) => [file, { references: [], knowledge: [] }]));
    for (const [file, content] of files) {
      if (!isList(file)) continue;
      files.delete(file);
      for (const k of lists) {
        for (const x of (parse(content)[k] ?? []) as any[]) {
          const from = origins.get(idOf(x));
          const ref = /^REF-[^#]+/.exec(x.sources?.[0] ?? '')?.[0];
          const name = k === 'references' ? 'references' : from?.kind === 'knowledge' ? `${from.request}-extracted` : (from && ref) || 'manual';
          const to = places.get(idOf(x)) ?? file.replace(/[^/]+$/, `${name}.yaml`);
          if (!merged.has(to)) merged.set(to, { references: [], knowledge: [] });
          merged.get(to)![k]!.push(x);
        }
      }
    }
    // 原来的先后不变，新的放在后面
    for (const [file, data] of merged) {
      if (!lists.some((k) => data[k]!.length)) continue;
      const old = [...places.keys()];
      for (const k of lists) data[k]!.sort((a, b) => (old.indexOf(idOf(a)) + 1 || Infinity) - (old.indexOf(idOf(b)) + 1 || Infinity) || 0);
      files.set(file, stringify(Object.fromEntries(Object.entries(data).filter(([k, x]) => k === 'knowledge' || x.length)), { lineWidth: 0 }));
    }
    return files;
  }
  /** 程序不得写记录文件；查询用的表须与记录一致 */
  async disposeFresh(): Promise<void> {
    try {
      const written = globSync(RECORD_FILES, { cwd: this.root });
      if (written.length) throw new Error(`程序写了记录文件：${written.join('、')}`);
      if (!this.edited() && !errorsIn(this.library()).length) await auditTables({ db: this.db!, root: this.root });
    } finally {
      this.dispose();
    }
  }
  dispose(): void {
    if (this.db) this.db.transaction = this.transaction!;
    for (const dir of [this.files, this.root]) rmSync(dir, { recursive: true, force: true });
  }
}

/** 把另一份记录文件并进来，用语表合成一份 */
export function addLibrary(copy: Copy, from: string): void {
  cpSync(join(from, 'records'), copy.path('records'), { recursive: true });
  const { structure_terms, symptom_tags } = read(join(from, VOCABULARY_FILE));
  copy.edit(VOCABULARY_FILE, (d) => { d.structure_terms.push(...structure_terms); d.symptom_tags.push(...symptom_tags); });
}

/** 某一页 Wiki 的正文，没有这一页时为空字符串 */
export const wikiBody = async (db: Db, slug: string): Promise<string> => (await db.select().from(schema.wikiPages)).find((p) => p.slug === slug)?.body ?? '';

/** 运行期间让某几次写入在提交时失败，nth 从 1 数起 */
export async function whileFailing<T>(db: Db, nth: (n: number) => boolean, run: () => Promise<T>): Promise<T> {
  const failing = Array.from({ length: 50 }, (_, i) => i + 1).filter(nth);
  await db.execute(sql.raw(`create sequence nth_write; create function fail_write() returns trigger language plpgsql as $$ begin
    if nextval('nth_write') in (${failing.join()}) then raise exception '模拟失败'; end if; return null; end $$;
    create constraint trigger fail_write after insert or update on library_state deferrable initially deferred for each row execute function fail_write()`));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    return await run();
  } finally {
    quiet.mockRestore();
    await db.execute(sql.raw('drop trigger fail_write on library_state; drop function fail_write(); drop sequence nth_write'));
  }
}
