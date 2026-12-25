// 读 PDF 的子进程，由 pdf-reader.ts 启动。解码图片是同步的，卡住或内存失控时，只有结束整个进程才拦得住

import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { DrawingUnavailable, drawPage, openPdf, pageText, readPage } from './pdf-pages.ts';

/** 正常的一份在 1 GB 以内：一张到上限的图片约 400 MB，解码和画图各要一份 */
const MAX_MEMORY = 3 * 1024 ** 3;
// 主线程卡住时计时器不走，所以另开线程看着：内存过多，或启动它的进程已经不在，就结束自己
const watching = once(new Worker(`const parent = Number(${process.ppid});
setInterval(() => {
  let gone = false;
  try { process.kill(parent, 0); } catch { gone = true; }
  if (gone || process.memoryUsage.rss() > ${MAX_MEMORY}) process.kill(process.pid, 'SIGKILL');
}, 250);`, { eval: true }), 'online');

export type PdfRequest = { id: number } & ({ do: 'open'; bytes: Uint8Array } | { do: 'read' | 'text' | 'draw'; no: number });
export type PdfReply = { id: number } & ({ result: unknown } | { problem: string; unavailable: boolean });

let doc: PDFDocumentProxy;
async function run(r: PdfRequest): Promise<unknown> {
  await watching;
  if (r.do === 'open') {
    doc = await openPdf(r.bytes);
    return doc.numPages;
  }
  if (r.do === 'read') return readPage(doc, r.no);
  if (r.do === 'draw') return drawPage(doc, r.no);
  const page = await doc.getPage(r.no);
  const text = await pageText(page, false);
  page.cleanup();
  return text;
}
process.on('message', (r: PdfRequest) => {
  void run(r).then((result): PdfReply => ({ id: r.id, result }), (e: Error): PdfReply => ({ id: r.id, problem: e.message, unavailable: e instanceof DrawingUnavailable })).then((reply) => process.send!(reply));
});
process.on('disconnect', () => process.exit());
