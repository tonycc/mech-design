import { PdfReader } from '@mech-design/wiki-compiler';

/** 一页的图片，按原样装进 PDF；filter 是 PDF 里的压缩方式 */
export interface ImagePage { image: Buffer; width: number; height: number; filter?: string; /** 盖在图片上的少量文字，如页码、水印 */ stamp?: string; /** 怎么画，默认铺满整页 */ ops?: string }

/** 生成一个最小可用的 PDF：字符串是文字页，空字符串是空白页，图片页没有文字层 */
export function buildTestPdf(pages: (string | ImagePage)[]): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const objects: Buffer[] = [];
  const add = (body: string | Buffer) => {
    objects.push(Buffer.from(body));
    return objects.length;
  };
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesId = add('');
  const pageIds: number[] = [];
  for (const page of pages) {
    const text = typeof page === 'string' ? page : (page.stamp ?? '');
    let picture = '';
    if (typeof page !== 'string') {
      const imageId = add(Buffer.concat([
        Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${page.filter ?? 'DCTDecode'} /Length ${page.image.length} >>\nstream\n`), page.image, Buffer.from('\nendstream'),
      ]));
      picture = `/XObject << /Im1 ${imageId} 0 R >> `;
    }
    const lines = text ? text.split('\n') : [];
    const ops = [...(typeof page === 'string' ? [] : [page.ops ?? 'q 612 0 0 792 0 0 cm /Im1 Do Q']), 'BT', '/F1 11 Tf', '50 750 Td', '14 TL'];
    for (const line of lines) ops.push(`(${esc(line)}) Tj T*`);
    ops.push('ET');
    const stream = ops.join('\n');
    const contentId = add(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << ${picture}/Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  objects[pagesId - 1] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  const parts: Buffer[] = [];
  let at = 0;
  const put = (body: string | Buffer) => {
    const bytes = Buffer.from(body);
    parts.push(bytes);
    at += bytes.length;
  };
  put('%PDF-1.4\n');
  const offsets = objects.map((body, i) => {
    const start = at;
    put(`${i + 1} 0 obj\n`);
    put(body);
    put('\nendobj\n');
    return start;
  });
  const xrefAt = at;
  put(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return Buffer.concat(parts);
}

/** 把文字印成图片，相当于扫描出来的一页 */
export async function scanned(text: string, stamp?: string): Promise<ImagePage> {
  const pdf = new PdfReader(buildTestPdf([text]));
  const image = Buffer.from((await pdf.draw(1)).jpeg);
  pdf.close();
  // 与 LONG_EDGE 和页面 612 × 792 对应
  return { image, width: 1700, height: 2200, ...(stamp ? { stamp } : {}) };
}
