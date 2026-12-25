// 上传文件的格式校验与纯文本提取（PDF、HTML、TXT）

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { UserError } from '@mech-design/server';
import { stripBlank, UPLOAD_MAX_BYTES, type UploadFormat } from '@mech-design/shared';
import { type ChildNode, isTag, isText } from 'domhandler';
import { parseDocument } from 'htmlparser2';
import { getDocument, OPS, type PDFDocumentProxy, type PDFPageProxy, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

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

// 中文字体的编码表、标准字体和扫描件常用的 JPEG 2000、JBIG2 解码程序都在这个包里；缺了不报错，只是读不出文字或画成空白
const PDFJS = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const ASSETS = { cMapUrl: join(PDFJS, 'cmaps/'), cMapPacked: true, standardFontDataUrl: join(PDFJS, 'standard_fonts/'), wasmUrl: join(PDFJS, 'wasm/'), iccUrl: join(PDFJS, 'iccs/') };

/** 打开 PDF，用完关闭 */
async function withPdf<T>(bytes: Buffer, read: (doc: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: VerbosityLevel.ERRORS, useSystemFonts: true, ...ASSETS });
  try {
    let doc: PDFDocumentProxy;
    try {
      doc = await task.promise;
    } catch (e) {
      throw new UserError(`无法读取这份 PDF：${(e as Error).message}`);
    }
    return await read(doc);
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

async function pageText(page: PDFPageProxy): Promise<string> {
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
  // 数据库存不了这个字符
  return lines.join('\n').replaceAll('\0', '');
}

/** 逐页提取 PDF 文本；扫描件（无文字层）的页面为空字符串 */
export const extractPdfPages = (bytes: Buffer): Promise<string[]> =>
  withPdf(bytes, async (doc) => {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      pages.push(await pageText(page));
      page.cleanup();
    }
    return pages;
  });

/** 文字层多到这个字数，就算整页是图片也不当作扫描页 */
const FEW = 200;
/** 图片盖住页面的这么多，才算整页图片 */
const WHOLE_PAGE = 0.8;
/** 乱码占到这么多，文字层就不能用 */
const GARBLED = 0.2;
/** 送去识别的图片，长边的像素 */
const LONG_EDGE = 2200;

type Matrix = [number, number, number, number, number, number];
const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
/** 页面上的图片总共盖住多少；none 为真时一张图片也没有 */
async function imageCover(page: PDFPageProxy): Promise<{ cover: number; none: boolean }> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const [x0, y0, x1, y1] = page.view as [number, number, number, number];
  let now: Matrix = [1, 0, 0, 1, 0, 0];
  const saved: Matrix[] = [];
  let area = 0;
  let count = 0;
  const IMAGES = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup]);
  fnArray.forEach((fn, i) => {
    const args = argsArray[i] as unknown[];
    if (fn === OPS.save) saved.push(now);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) now = saved.pop() ?? now;
    else if (fn === OPS.transform) now = times(now, (Array.isArray(args[0]) ? args[0] : args) as Matrix);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(now);
      if (args[0]) now = times(now, args[0] as Matrix);
    } else if (IMAGES.has(fn)) {
      count++;
      // 图片画在单位正方形里
      area += Math.abs(now[0] * now[3] - now[1] * now[2]);
    }
  });
  return { cover: area / Math.max(1, (x1 - x0) * (y1 - y0)), none: count === 0 };
}

async function draw(doc: PDFDocumentProxy, page: PDFPageProxy, longEdge: number) {
  const size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: longEdge / Math.max(size.width, size.height) });
  const { canvas, context } = (doc.canvasFactory as { create: (w: number, h: number) => { canvas: NodeCanvas; context: NodeContext } }).create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvas, canvasContext: context, viewport } as unknown as Parameters<PDFPageProxy['render']>[0]).promise;
  return { canvas, context };
}
/** pdfjs 在 Node 里用 @napi-rs/canvas，各平台都有预编译包 */
interface NodeCanvas { width: number; height: number; encode: (format: 'jpeg', quality: number) => Promise<Buffer> }
interface NodeContext { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } }

/** 画出来全是同一种颜色 */
async function isPlain(doc: PDFDocumentProxy, page: PDFPageProxy): Promise<boolean> {
  const { canvas, context } = await draw(doc, page, 600);
  const pixels = new Uint32Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
  return pixels.every((p) => p === pixels[0]);
}

const garbled = (text: string) => (text.match(/[\uFFFD\p{Co}\p{Cc}]/gu) ?? []).length > text.length * GARBLED;

export type PdfPage =
  /** 有文字层 */
  | { kind: 'text'; text: string }
  /** 文字在图片里，或文字层是乱码，须识别 */
  | { kind: 'scan' }
  | { kind: 'blank' }
  /** 有图片却画不出来 */
  | { kind: 'broken'; problem: string };

async function classify(doc: PDFDocumentProxy, page: PDFPageProxy): Promise<PdfPage> {
  const text = await pageText(page);
  const solid = stripBlank(text.replace(/\n/g, ''));
  if (solid.length >= FEW && !garbled(solid)) return { kind: 'text', text };
  try {
    const { cover, none } = await imageCover(page);
    if (solid && !garbled(solid) && cover < WHOLE_PAGE) return { kind: 'text', text };
    if (!(await isPlain(doc, page))) return { kind: 'scan' };
    return none && !solid ? { kind: 'blank' } : { kind: 'broken', problem: '页面上有内容，但画不出来' };
  } catch (e) {
    return { kind: 'broken', problem: `页面转不成图片：${(e as Error).message}` };
  }
}

/** 逐页判断是文字页、扫描页还是空白页 */
export const readPdfPages = (bytes: Buffer): Promise<PdfPage[]> =>
  withPdf(bytes, async (doc) => {
    const pages: PdfPage[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      pages.push(await classify(doc, page));
      page.cleanup();
    }
    return pages;
  });

/** 把指定的几页依次转成 JPEG；页码从 1 开始 */
export const eachPdfImage = (bytes: Buffer, numbers: number[], use: (no: number, jpeg: Buffer) => Promise<void>): Promise<void> =>
  withPdf(bytes, async (doc) => {
    for (const no of numbers) {
      const page = await doc.getPage(no);
      const { canvas } = await draw(doc, page, LONG_EDGE);
      const jpeg = await canvas.encode('jpeg', 90);
      page.cleanup();
      await use(no, jpeg);
    }
  });

/** 标题前后的记号，正文里不会有 */
export const HEADING_MARK = '\u0001';

/** 从普通 HTML 提取保留换行结构的纯文本。marked 为真时标出各级标题，数字上标前加 ^，免得 10 的 5 次方变成 105 */
export function extractHtmlText(html: string, marked = false): string {
  const parts: string[] = [];
  const walk = (nodes: readonly ChildNode[]) => {
    for (const node of nodes) {
      if (isText(node)) {
        const text = node.data.replace(/[\r\n\t]+/g, ' ');
        if (text) parts.push(marked ? text.replaceAll(HEADING_MARK, '') : text);
      } else if (isTag(node)) {
        const name = node.name.toLowerCase();
        if (SKIP_TAGS.has(name)) continue;
        const heading = marked && /^h[1-6]$/.test(name) ? HEADING_MARK : '';
        if (BLOCK_TAGS.has(name)) parts.push(`\n${heading}`);
        if (marked && name === 'sup') parts.push('^');
        walk(node.children);
        // 相邻两格的数字不能连成一个
        if (name === 'td' || name === 'th') parts.push(' ');
        if (BLOCK_TAGS.has(name)) parts.push(`${heading}\n`);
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
