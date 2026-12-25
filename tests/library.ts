import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { writePages } from '../packages/wiki-compiler/src/weaver-linter.ts';

export const REPO = fileURLToPath(new URL('..', import.meta.url));
export const DEMO = fileURLToPath(new URL('./fixtures/library', import.meta.url));
export const DOMAIN = 'domains/demo-hinge';
export const FAMILY = `${DOMAIN}/records/patents/FAM-DEMO`;

/** 复制一份虚构知识库，供测试改坏 */
export class Copy {
  readonly root = mkdtempSync(join(tmpdir(), 'mech-library-'));
  constructor() {
    cpSync(DEMO, this.root, { recursive: true });
  }
  path(file: string): string {
    return join(this.root, file);
  }
  edit(file: string, change: (data: any) => void): this {
    const path = this.path(file);
    const data = parse(readFileSync(path, 'utf8'));
    change(data);
    writeFileSync(path, file.endsWith('.json') ? JSON.stringify(data) : stringify(data));
    return this;
  }
  write(file: string, content: string): this {
    writeFileSync(this.path(file), content);
    return this;
  }
  remove(file: string): this {
    rmSync(this.path(file), { recursive: true });
    return this;
  }
  /** 改完记录后，重新生成页面 */
  pages(): this {
    writePages(this.root);
    return this;
  }
  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}
