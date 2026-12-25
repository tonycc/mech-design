// 读 PDF 的一页：文字层、图片占多大，以及把页面转成图片。只在子进程里运行，见 pdf-child.ts

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { stripBlank } from '@mech-design/shared';
import { getDocument, OPS, type PDFDocumentProxy, type PDFPageProxy, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** 一张图片最多这么多像素。A3 按 600 dpi 扫描约 7000 万；解码后每像素 4 字节，合 400 MB */
export const MAX_IMAGE_PIXELS = 100_000_000;
/** 送去识别的图片，长边的像素：A4 约合 190 dpi，小字仍清楚，也在各接口的图片上限以内 */
const LONG_EDGE = 2200;
/** 文字层少于这么多字，页面上又有图片或轮廓时，不能只靠文字层 */
const FEW = 200;
/** 图片盖住页面的这么多，就算文字层不少也要识别 */
const MOST = 0.5;
/** 小于这么多的是徽标、图标，不提示 */
const SOME = 0.03;
/** 填充的轮廓多到这么多，可能是转成轮廓的文字；文字层不少的页多半是插图和表格线，要求更多 */
const OUTLINES = { few: 50, many: 300 };
/** 乱码占到这么多，文字层就不能用 */
const GARBLED = 0.2;

// 中文字体的编码表、标准字体和扫描件常用的 JPEG 2000、JBIG2 解码程序都在这个包里；缺了不报错，只是读不出文字或画成空白
const PDFJS = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const ASSETS = { cMapUrl: join(PDFJS, 'cmaps/'), cMapPacked: true, standardFontDataUrl: join(PDFJS, 'standard_fonts/'), wasmUrl: join(PDFJS, 'wasm/'), iccUrl: join(PDFJS, 'iccs/') };

/** 本机画不了任何页面，与这份文件无关 */
export class DrawingUnavailable extends Error {}

export interface PageFacts {
  text: string;
  /** 文字层是乱码，或没有文字层 */
  unusable: boolean;
  /** 页面上的图片和文字轮廓：没有、有一些、占了大半 */
  pictures: 'none' | 'some' | 'most';
  /** 画出来全是同一种颜色；只在没有可用文字时才画 */
  plain: boolean;
  /** 有图片超过像素上限，没有解码 */
  oversized: boolean;
}

let oversized = false;
// 超过上限的图片 pdfjs 直接丢掉，只在这里提一句，不记下就会当成空白页
console.warn = (message: unknown) => { if (String(message).includes('exceeded maximum allowed size')) oversized = true; };

export const openPdf = (bytes: Uint8Array): Promise<PDFDocumentProxy> =>
  getDocument({ data: new Uint8Array(bytes), verbosity: VerbosityLevel.WARNINGS, useSystemFonts: true, maxImageSize: MAX_IMAGE_PIXELS, canvasMaxAreaInBytes: MAX_IMAGE_PIXELS * 4, ...ASSETS }).promise;

/** 按行取出文字层。marks 为真时，上标写成 ^、下标写成 _ */
export async function pageText(page: PDFPageProxy, marks: boolean): Promise<string> {
  const content = await page.getTextContent();
  const lines: string[] = [];
  let current = '';
  let lastY: number | undefined;
  /** 本行正文的基线、字号和右端 */
  let base: { y: number; size: number; right: number } | undefined;
  let shifted = '';
  /** pdfjs 在上标前后也断行，看过下一段在哪里再说 */
  let ended = false;
  const endLine = () => {
    if (current.trim()) lines.push(current.trim());
    current = '';
    lastY = undefined;
    base = undefined;
    ended = false;
  };
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const [, , c = 0, d = 0, x = 0, y = 0] = item.transform as number[];
    const size = Math.hypot(c, d);
    if (marks && item.str.trim() && size) {
      const near = base && current.trim() && x - base.right < base.size * 0.6 && x - base.right > -base.size * 0.5;
      if (base && near) {
        const rise = (y - base.y) / base.size;
        const small = size < base.size * 0.85;
        const mark = rise > 0.12 && rise < 0.8 && (small || /^[+\-−–]?\d{1,3}$/.test(item.str.trim())) ? '^' : small && rise < -0.05 && rise > -0.6 ? '_' : '';
        if (mark) {
          current += `${mark === shifted ? '' : mark}${item.str.trim()}`;
          shifted = mark;
          base.right = x + item.width;
          ended = item.hasEOL;
          continue;
        }
        if (Math.abs(rise) < 0.05) ended = false;
      }
      if (ended) endLine();
    }
    const row = Math.round(y);
    if (lastY !== undefined && Math.abs(row - lastY) > 2 && current.trim() && (!marks || item.str.trim())) endLine();
    current += item.str;
    if (item.str.trim()) {
      base = { y, size, right: x + item.width };
      shifted = '';
      lastY = row;
    } else if (!marks) {
      lastY = row;
    }
    if (item.hasEOL && (!marks || !base)) endLine();
    else if (item.hasEOL) ended = true;
  }
  if (current.trim()) lines.push(current.trim());
  // 数据库存不了这个字符
  return lines.join('\n').replaceAll('\0', '');
}

type Matrix = [number, number, number, number, number, number];
const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
/** pdfjs 的路径数据：每段先是种类，后面跟着坐标 */
const COORDINATES = [2, 2, 6, 4, 0];
/** 一条路径里有几个图形；整行文字常合成一条路径 */
function subpaths(data?: ArrayLike<number> | null): number {
  let count = 0;
  for (let i = 0; data && i < data.length; i += 1 + (COORDINATES[data[i]!] ?? 0)) if (data[i] === 0) count++;
  return count;
}
const GRID = 50;
/** 图片总共盖住页面多少，重叠的只算一次；outlines 是填充的轮廓有几处 */
async function picturesOn(page: PDFPageProxy): Promise<{ cover: number; outlines: number }> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const [x0, y0, x1, y1] = page.view as [number, number, number, number];
  const cells = new Uint8Array(GRID * GRID);
  /** 图片画在单位正方形里 */
  const mark = (m: Matrix) => {
    const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]].map((x) => ((x - x0) / (x1 - x0)) * GRID);
    const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]].map((y) => ((y - y0) / (y1 - y0)) * GRID);
    // 切成细条的，每条不足一格也要算上
    const [left, right, bottom, top] = [Math.floor(Math.min(...xs)), Math.ceil(Math.max(...xs)), Math.floor(Math.min(...ys)), Math.ceil(Math.max(...ys))];
    for (let row = Math.max(0, bottom); row < Math.min(GRID, top); row++) cells.fill(1, row * GRID + Math.min(GRID, Math.max(0, left)), row * GRID + Math.max(0, Math.min(GRID, right)));
  };
  let now: Matrix = [1, 0, 0, 1, 0, 0];
  const saved: Matrix[] = [];
  let outlines = 0;
  fnArray.forEach((fn, i) => {
    const args = (argsArray[i] ?? []) as unknown[];
    const repeated = (scale: Matrix, positions: ArrayLike<number>) => { for (let k = 0; k < positions.length; k += 2) mark(times(now, [scale[0], scale[1], scale[2], scale[3], positions[k]!, positions[k + 1]!])); };
    switch (fn) {
      case OPS.save: saved.push(now); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: now = saved.pop() ?? now; break;
      case OPS.transform: now = times(now, (Array.isArray(args[0]) ? args[0] : args) as Matrix); break;
      case OPS.paintFormXObjectBegin:
        saved.push(now);
        if (args[0]) now = times(now, args[0] as Matrix);
        break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: case OPS.paintSolidColorImageMask: mark(now); break;
      // pdfjs 把连着的几张小图合成一次，各自的位置写在参数里
      case OPS.paintInlineImageXObjectGroup: for (const { transform } of args[1] as { transform: Matrix }[]) mark(times(now, transform)); break;
      case OPS.paintImageMaskXObjectGroup: for (const { transform } of args[0] as { transform: Matrix }[]) mark(times(now, transform)); break;
      case OPS.paintImageXObjectRepeat: repeated([args[1] as number, 0, 0, args[2] as number, 0, 0], args[3] as ArrayLike<number>); break;
      case OPS.paintImageMaskXObjectRepeat: repeated([args[1] as number, args[2] as number, args[3] as number, args[4] as number, 0, 0], args[5] as ArrayLike<number>); break;
      case OPS.constructPath: if (([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke] as unknown[]).includes(args[0])) outlines += subpaths((args[1] as [ArrayLike<number> | null] | undefined)?.[0]); break;
    }
  });
  return { cover: cells.reduce((n, c) => n + c, 0) / cells.length, outlines };
}

/** pdfjs 在 Node 里用 @napi-rs/canvas，各平台都有预编译包 */
interface NodeCanvas { width: number; height: number; encode: (format: 'jpeg', quality: number) => Promise<Buffer> }
interface NodeContext { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } }
type Factory = { create: (w: number, h: number) => { canvas: NodeCanvas; context: NodeContext } };

let checked = false;
/** 先画一小块试试：缺了画图的组件时，每一页都画不了，不能怪这份文件 */
async function checkDrawing(factory: Factory): Promise<void> {
  if (checked) return;
  try {
    const { canvas } = factory.create(8, 8);
    if (!(await canvas.encode('jpeg', 90)).length) throw new Error('画不出图片');
  } catch (e) {
    throw new DrawingUnavailable((e as Error).message.split('\n')[0]);
  }
  checked = true;
}
async function draw(doc: PDFDocumentProxy, page: PDFPageProxy, longEdge: number) {
  const factory = doc.canvasFactory as Factory;
  await checkDrawing(factory);
  const size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: longEdge / Math.max(size.width, size.height) });
  const { canvas, context } = factory.create(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  await page.render({ canvas, canvasContext: context, viewport } as unknown as Parameters<PDFPageProxy['render']>[0]).promise;
  return { canvas, context };
}

export async function readPage(doc: PDFDocumentProxy, no: number): Promise<PageFacts> {
  const page = await doc.getPage(no);
  oversized = false;
  const text = await pageText(page, true);
  const solid = stripBlank(text);
  const unusable = !solid || (solid.match(/[\uFFFD\p{Co}\p{Cc}]/gu) ?? []).length > solid.length * GARBLED;
  const { cover, outlines } = await picturesOn(page);
  const few = solid.length < FEW;
  let plain = false;
  if (unusable) {
    const { canvas, context } = await draw(doc, page, 600);
    const pixels = new Uint32Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    plain = pixels.every((p) => p === pixels[0]);
  }
  page.cleanup();
  return { text, unusable, plain, oversized, pictures: cover >= MOST ? 'most' : cover >= SOME || oversized || outlines >= (few ? OUTLINES.few : OUTLINES.many) ? 'some' : 'none' };
}

export async function drawPage(doc: PDFDocumentProxy, no: number): Promise<{ jpeg: Buffer; oversized: boolean }> {
  const page = await doc.getPage(no);
  oversized = false;
  const { canvas } = await draw(doc, page, LONG_EDGE);
  const jpeg = await canvas.encode('jpeg', 90);
  page.cleanup();
  return { jpeg, oversized };
}
