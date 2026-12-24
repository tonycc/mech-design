import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { parse } from 'yaml';

/**
 * 有没有实质内容：空值、空白文字、空的列表和对象，以及只由这些组成的结构都算没有。
 * blankFields 用于空白表单：写了名称、值留空的字段也算内容
 */
export function hasContent(value: unknown, { blankFields = false } = {}, seen = new Set<object>()): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value !== 'object') return true;
  // YAML 的锚点可以引用自身
  if (seen.has(value)) return false;
  seen.add(value);
  if (blankFields && !Array.isArray(value) && Object.values(value).some((v) => v === null || v === '')) return true;
  return Object.values(value).some((v) => hasContent(v, { blankFields }, seen));
}

const COMMENTS: Record<string, RegExp> = {
  '.md': /<!--[\s\S]*?(-->|$)/g,
  '.html': /<!--[\s\S]*?(-->|$)/g,
  '.ts': /\/\*[\s\S]*?\*\/|\/\/.*/g,
};

/** 返回文件的问题，有实质内容时返回 undefined */
export function emptyFileProblem(path: string): string | undefined {
  const empty = '没有实质内容（空文件、只有空白或注释、只有空结构都不算）';
  const kind = extname(path).toLowerCase();
  try {
    const text = readFileSync(path, 'utf8');
    if (kind === '.yaml' || kind === '.yml' || kind === '.json') {
      const value: unknown = kind === '.json' && text.trim() ? JSON.parse(text) : parse(text);
      return hasContent(value, { blankFields: true }) ? undefined : empty;
    }
    // 只剩标记符号的也算空，如单独的 # 或分隔线
    return /[\p{L}\p{N}]/u.test(text.replace(COMMENTS[kind] ?? /(?!)/g, '')) ? undefined : empty;
  } catch (e) {
    return `读取失败：${(e as Error).message}`;
  }
}

/** 目录下的全部文件，含子目录，不含隐藏文件；目录不存在时为空 */
export function listFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir).filter((f) => !f.startsWith('.')).sort().flatMap((name) => {
    const path = join(dir, name);
    const isDirectory = statSync(path, { throwIfNoEntry: false })?.isDirectory();
    return isDirectory ? listFiles(path, `${prefix}${name}/`) : [`${prefix}${name}`];
  });
}
