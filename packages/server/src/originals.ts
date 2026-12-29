// 查看原件：抓取时保存的专利页，和上传的文件。只按编号取，路径从库里查

import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { type Db, UserError } from './db/client.ts';
import { libraryRecords, patentDocuments } from './db/schema.ts';
import { getUpload } from './db/uploads.ts';

const RAW = /^(?:common|domains\/[^/]+)\/raw\/(?:[^/]+\/)*[^/]+$/;
/** 网页来自外面：不运行脚本，不请求别的地址，也不当作门户的页面 */
const PAGE = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const TYPES: Record<string, { format: 'pdf' | 'html' | 'txt'; type: string; policy: string }> = {
  // PDF 由浏览器自带的阅读器显示，加了 sandbox 就打不开
  '.pdf': { format: 'pdf', type: 'application/pdf', policy: "frame-ancestors 'self'" },
  '.html': { format: 'html', type: 'text/html; charset=utf-8', policy: PAGE },
  '.txt': { format: 'txt', type: 'text/plain; charset=utf-8', policy: PAGE },
};
export interface Original { path: string; format: 'pdf' | 'html' | 'txt'; name: string }

/** 原件在磁盘上的位置。不在 raw/ 里、经链接指到外面、类型不认识或文件不在的，返回 null */
export async function findOriginal(root: string, path: string | null | undefined): Promise<Original | null> {
  if (!path || !RAW.test(path) || path.split('/').some((p) => p === '..' || p === '.')) return null;
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) return null;
  try {
    const home = await realpath(join(root, path.slice(0, path.indexOf('/raw/') + 4)));
    const file = await realpath(join(root, path));
    return file.startsWith(home + sep) && (await stat(file)).isFile() ? { path: file, format: type.format, name: path.slice(path.lastIndexOf('/') + 1) } : null;
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
}

/** 这件专利现用的文本是从哪个原件解析的；没有这件时为 undefined */
export async function patentOriginal(db: Db, root: string, docId: string): Promise<Original | null | undefined> {
  const [row] = await db.select({ domainId: libraryRecords.domainId, content: libraryRecords.content }).from(libraryRecords)
    .innerJoin(patentDocuments, eq(patentDocuments.docId, libraryRecords.id)).where(and(eq(libraryRecords.kind, 'patent'), eq(libraryRecords.id, docId)));
  if (!row) return undefined;
  const file = (row.content as { raw_file?: string }).raw_file;
  const base = row.domainId === 'common' ? 'common' : `domains/${row.domainId}`;
  return findOriginal(root, file && (/^(?:common|domains)\//.test(file) ? file : `${base}/${file}`));
}

export async function uploadOriginal(db: Db, root: string, id: number): Promise<Original | null> {
  const file = await getUpload(db, id);
  const found = file && (await findOriginal(root, file.path));
  return found ? { ...found, name: file.fileName ?? found.name } : null;
}

export async function readOriginal(original: Original | null | undefined): Promise<{ data: Buffer; headers: Record<string, string> }> {
  if (!original) throw Object.assign(new UserError('没有找到保存的原件'), { statusCode: 404 });
  const { type, policy } = Object.values(TYPES).find((t) => t.format === original.format)!;
  return {
    data: await readFile(original.path),
    headers: {
      'content-type': type, 'content-security-policy': policy, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-cache',
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(original.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    },
  };
}
