// 上传文件的格式校验与纯文本提取（PDF、HTML、TXT）

import { UserError } from '@mech-design/server';
import { UPLOAD_MAX_BYTES, type UploadFormat } from '@mech-design/shared';
import { type ChildNode, isTag, isText } from 'domhandler';
import { parseDocument } from 'htmlparser2';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

const BLOCK_TAGS = new Set(['p', 'div', 'li', 'tr', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'claim', 'blockquote', 'pre']);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
const PDF_HEADER = Buffer.from('%PDF-');

/** 校验上传文件大小、魔数和文本编码，防止不支持或损坏的文件混入 */
export function verifyFileBytes(format: UploadFormat, bytes: Buffer): void {
  if (!bytes.length) throw new UserError('文件内容为空');
  if (bytes.length > UPLOAD_MAX_BYTES) throw new UserError(`文件超过 ${Math.round(UPLOAD_MAX_BYTES / 1024 / 1024)} MB 上限`);
  if (format === 'pdf') {
    const head = bytes.subarray(0, Math.min(bytes.length, 1024));
    if (head.indexOf(PDF_HEADER) < 0) throw new UserError('文件不是有效的 PDF，格式不支持或已损坏');
    return;
  }
  if (bytes.includes(0)) throw new UserError(`文件不是有效的 ${format.toUpperCase()} 文本，格式不支持`);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new UserError(`文件不是 UTF-8 编码的 ${format.toUpperCase()} 文本，请转换后重新上传`);
  }
}

/** 逐页提取 PDF 文本；扫描件（无文字层）的页面为空字符串 */
export async function extractPdfPages(bytes: Buffer): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: VerbosityLevel.ERRORS, useSystemFonts: true });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => undefined);
    throw new UserError(`无法读取这份 PDF：${(e as Error).message}`);
  }
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let current = '';
      let lastY: number | undefined;
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const y = Array.isArray(item.transform) ? Math.round(Number(item.transform[5] ?? 0)) : lastY;
        if (lastY !== undefined && y !== undefined && Math.abs(y - lastY) > 2 && current.trim()) {
          lines.push(current.trim());
          current = '';
        }
        current += item.str;
        if (item.hasEOL) {
          if (current.trim()) lines.push(current.trim());
          current = '';
          lastY = undefined;
        } else {
          lastY = y;
        }
      }
      if (current.trim()) lines.push(current.trim());
      pages.push(lines.join('\n'));
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** 从普通 HTML 提取保留换行结构的纯文本 */
export function extractHtmlText(html: string): string {
  const parts: string[] = [];
  const walk = (nodes: readonly ChildNode[]) => {
    for (const node of nodes) {
      if (isText(node)) {
        const text = node.data.replace(/[\r\n\t]+/g, ' ');
        if (text) parts.push(text);
      } else if (isTag(node)) {
        const name = node.name.toLowerCase();
        if (SKIP_TAGS.has(name)) continue;
        if (BLOCK_TAGS.has(name)) parts.push('\n');
        walk(node.children);
        if (BLOCK_TAGS.has(name)) parts.push('\n');
      }
    }
  };
  walk(parseDocument(html).children as ChildNode[]);
  return parts
    .join('')
    .replace(/[ \u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按文件格式提取纯文本；PDF 另返回每页文本 */
export async function extractText(format: UploadFormat, bytes: Buffer): Promise<{ text: string; pages?: string[] }> {
  verifyFileBytes(format, bytes);
  if (format === 'txt') {
    const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    return { text };
  }
  if (format === 'html') {
    const html = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    return { text: extractHtmlText(html) };
  }
  const pages = await extractPdfPages(bytes);
  return { text: pages.filter(Boolean).join('\n\n'), pages };
}
