// 查看原件：抓取时保存的专利页，和上传的文件。只按编号取，路径从库里查

import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { type Db, UserError } from './db/client.ts';
import { libraryRecords, patentDocuments } from './db/schema.ts';
import { type PdfState, pdfStateOf, readPdfs } from './db/patent-pdfs.ts';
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

/** 看到的原件；另存过 PDF 的看 PDF，否则看解析用的那个原件。pdf 写明现用的公开文本有没有 PDF，只在看的是网页时才有。没有这件时为 undefined */
export interface PatentOriginal { file: Original | null; pdf: Exclude<PdfState, 'saved'> | 'waiting' | null }
export async function patentOriginal(db: Db, root: string, docId: string, collection: boolean): Promise<PatentOriginal | undefined> {
  const [row] = await db.select({ domainId: libraryRecords.domainId, content: libraryRecords.content }).from(libraryRecords)
    .innerJoin(patentDocuments, eq(patentDocuments.docId, libraryRecords.id)).where(and(eq(libraryRecords.kind, 'patent'), eq(libraryRecords.id, docId)));
  if (!row) return undefined;
  const { raw_file: raw, effective_publication: publication } = row.content as { raw_file?: string; effective_publication: string };
  // 没有采集用的表时，也就没有另存过 PDF
  const saved = collection ? (await readPdfs(db, [publication])).get(publication) : undefined;
  const pdf = await findOriginal(root, saved?.path);
  if (pdf) return { file: pdf, pdf: null };
  const base = row.domainId === 'common' ? 'common' : `domains/${row.domainId}`;
  const file = await findOriginal(root, raw && (/^(?:common|domains)\//.test(raw) ? raw : `${base}/${raw}`));
  const state = pdfStateOf(saved);
  return { file, pdf: collection && file?.format === 'html' ? (state === null || state === 'saved' ? 'waiting' : state) : null };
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
