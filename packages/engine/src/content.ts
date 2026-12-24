import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { parse } from 'yaml';

const isBlank = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === 'string' ? value.trim() === '' : typeof value === 'object' && !Object.keys(value).length);

/**
 * 有没有实质内容：空值、空白文字、空的列表和对象，以及只由这些组成的结构都算没有。
 * blankFields 用于空白表单：写了名称、值留空的字段也算内容
 */
function hasContent(value: unknown, blankFields = false, seen = new Set<object>()): boolean {
  if (isBlank(value)) return false;
  if (typeof value !== 'object' || value === null) return true;
  // YAML 的锚点可以引用自身
  if (seen.has(value)) return false;
  seen.add(value);
  const values: unknown[] = Object.values(value);
  if (blankFields && !Array.isArray(value) && values.some((v) => v === null || v === '')) return true;
  return values.some((v) => hasContent(v, blankFields, seen));
}

/** 空白表单允许字段留空，但只有一个顶层键且值为空的，看不出是表单 */
function hasFormContent(value: unknown): boolean {
  const values: unknown[] = typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.values(value) : [];
  return hasContent(values.length === 1 ? values[0] : value, true);
}

function blankPaths(value: unknown, path = '', seen = new Set<object>()): string[] {
  if (isBlank(value)) return [path];
  if (typeof value !== 'object' || value === null || seen.has(value)) return [];
  seen.add(value);
  if (Array.isArray(value)) return value.flatMap((v, i) => blankPaths(v, `${path}[${i}]`, seen));
  return Object.entries(value).flatMap(([k, v]) => blankPaths(v, path ? `${path}.${k}` : k, seen));
}

/** 方案没有规定规则的格式，只看两点：顶层的列表或对象里有内容，而且没有留空的地方 */
export function rulesProblem(rules: unknown): string | undefined {
  const blanks = blankPaths(rules).filter(Boolean);
  const where = blanks.length ? `空的位置：${blanks.join('、')}` : '';
  const filled = Array.isArray(rules)
    ? hasContent(rules)
    : typeof rules === 'object' && rules !== null && Object.values(rules).some((v) => typeof v === 'object' && hasContent(v));
  if (!filled) return `规则是空的：顶层须有写了内容的列表或对象，版本、说明等单个值不算${where && `；${where}`}；请填写推导规则`;
  return where ? `规则没有填完，${where}；请填写，用不到的就删除` : undefined;
}

const TAG = /<\/?[a-z][a-z0-9-]*(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const isFormField = (tag: string): boolean =>
  /^<(input|select|textarea)\s/i.test(tag) && /\sname\s*=\s*(?:"\s*[^"\s]|'\s*[^'\s]|[^\s"'>])/i.test(tag)
  && !/\stype\s*=\s*["']?(hidden|submit|button|reset|image)\b/i.test(tag);

function textHasContent(kind: string, source: string): boolean {
  let text = source;
  if (kind === '.ts') text = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
  if (['.md', '.markdown', '.html', '.htm'].includes(kind)) {
    text = text.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<(!doctype|\?xml)[^>]*>/gi, '').replace(/<(head|script|style)(?=[\s>])[\s\S]*?<\/\1\s*>/gi, '');
    if (text.match(TAG)?.some(isFormField)) return true;
    text = text.replace(TAG, '').replace(/&(nbsp|ensp|emsp|thinsp|#160|#xa0);/gi, '');
  }
  // 只剩标记符号的也算空，如单独的 # 或分隔线
  return /[\p{L}\p{N}]/u.test(text);
}

export type FileState = { state: 'filled' } | { state: 'empty' } | { state: 'unreadable'; reason: string };
export const EMPTY = '没有实质内容（空文件、只有空白、注释或标签、只有空结构都不算）';

export function inspectFile(path: string, { form = false } = {}): FileState {
  const kind = extname(path).toLowerCase();
  let filled: boolean;
  try {
    const text = readFileSync(path, 'utf8');
    if (['.yaml', '.yml', '.json'].includes(kind)) {
      const value: unknown = kind === '.json' && text.trim() ? JSON.parse(text) : parse(text);
      filled = form ? hasFormContent(value) : hasContent(value);
    } else {
      filled = textHasContent(kind, text);
    }
  } catch (e) {
    // 解析错误会另附原文片段，只取第一行
    return { state: 'unreadable', reason: (e as Error).message.split('\n')[0]!.replace(/:$/, '') };
  }
  return { state: filled ? 'filled' : 'empty' };
}

export interface Listing {
  files: string[];
  /** 没有读到的地方，不能当作没有文件 */
  problems: { path: string; reason: string }[];
}

/** 目录下的全部文件，含子目录，不含隐藏文件；目录不存在时为空 */
export function listFiles(dir: string): Listing {
  const found: Listing = { files: [], problems: [] };
  const visit = (path: string, name: string) => {
    try {
      const entry = lstatSync(path, { throwIfNoEntry: false });
      if (!entry) return;
      const isDirectory = (entry.isSymbolicLink() ? statSync(path) : entry).isDirectory();
      if (entry.isSymbolicLink() && isDirectory) {
        found.problems.push({ path: name, reason: '是指向目录的符号链接，没有读取；请换成实际的目录或删除链接' });
      } else if (isDirectory) {
        for (const child of readdirSync(path).sort()) if (!child.startsWith('.')) visit(join(path, child), name ? `${name}/${child}` : child);
      } else if (name) {
        found.files.push(name);
      }
    } catch (e) {
      found.problems.push({ path: name, reason: `无法读取：${(e as Error).message}；请检查权限或链接指向` });
    }
  };
  visit(dir, '');
  return found;
}
