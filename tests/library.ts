import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { readLibrary } from '../packages/wiki-compiler/src/library.ts';
import { stalePages, writePages } from '../packages/wiki-compiler/src/weaver-linter.ts';

export const REPO = fileURLToPath(new URL('..', import.meta.url));
export const DEMO = fileURLToPath(new URL('./fixtures/library', import.meta.url));
export const DOMAIN = 'domains/demo-hinge';
export const FAMILY = `${DOMAIN}/records/patents/FAM-DEMO`;

/** 复制一份虚构知识库，供测试改坏 */
export class Copy {
  readonly root = mkdtempSync(join(tmpdir(), 'mech-library-'));
  /** 测试直接改过文件，还没有重新生成页面 */
  private edited = false;
  constructor() {
    cpSync(DEMO, this.root, { recursive: true });
  }
  path(file: string): string {
    return join(this.root, file);
  }
  edit(file: string, change: (data: any) => void): this {
    this.edited = true;
    const path = this.path(file);
    const data = parse(readFileSync(path, 'utf8'));
    change(data);
    writeFileSync(path, file.endsWith('.json') ? JSON.stringify(data) : stringify(data));
    return this;
  }
  write(file: string, content: string): this {
    this.edited = true;
    writeFileSync(this.path(file), content);
    return this;
  }
  remove(file: string): this {
    this.edited = true;
    rmSync(this.path(file), { recursive: true });
    return this;
  }
  /** 改完记录后，重新生成页面 */
  pages(): this {
    writePages(this.root);
    this.edited = false;
    return this;
  }
  /** 记录只由程序改过时，不应留下过期的页面 */
  disposeFresh(): void {
    const stale = this.edited ? [] : stalePages(readLibrary(this.root)).map((p) => `${p.where}  ${p.stale!}`);
    this.dispose();
    if (stale.length) throw new Error(`程序改了记录，却留下过期的页面：\n${stale.join('\n')}`);
  }
  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}
