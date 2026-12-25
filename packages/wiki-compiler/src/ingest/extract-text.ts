// 上传文件的格式校验与纯文本提取（PDF、HTML、TXT）

import { UserError } from '@mech-design/server';
import { UPLOAD_MAX_BYTES, type UploadFormat } from '@mech-design/shared';
import { type ChildNode, isTag, isText } from 'domhandler';
import { parseDocument } from 'htmlparser2';
import { extractPdfPages } from './pdf-reader.ts';

/** 专利原件按这份名单分行：其中有 claim-ref、figref 这类夹在句子里的标签，不能另起一行 */
const BLOCK_TAGS = new Set(['p', 'div', 'li', 'tr', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'claim', 'blockquote', 'pre']);
/** 论文、标准和手册里只有这些标签不另起一行，其余一律隔开，免得相邻两项的数字连成一个 */
const INLINE_TAGS = new Set([
  'a', 'abbr', 'acronym', 'b', 'bdi', 'bdo', 'big', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr',
  // 公式
  'math', 'semantics', 'mrow', 'mstyle', 'mi', 'mn', 'mo', 'mtext', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mpadded', 'mphantom',
]);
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

/** 标题前后的记号，正文里不会有 */
export const HEADING_MARK = '\u0001';

/** 从普通 HTML 提取保留换行结构的纯文本。marked 为真时标出各级标题，上标前加 ^、下标前加 _、分数用 ⁄，免得 10 的 5 次方变成 105 */
export function extractHtmlText(html: string, marked = false): string {
  const parts: string[] = [];
  const mark = (s: string) => { if (marked) parts.push(s); };
  const walk = (nodes: readonly ChildNode[]) => {
    for (const node of nodes) {
      if (isText(node)) {
        const text = node.data.replace(/[\r\n\t]+/g, ' ');
        if (text) parts.push(marked ? text.replaceAll(HEADING_MARK, '') : text);
      } else if (isTag(node)) {
        const name = node.name.toLowerCase();
        if (SKIP_TAGS.has(name) || (marked && (name === 'annotation' || name === 'annotation-xml'))) continue;
        if (marked && ['msup', 'msub', 'msubsup', 'mfrac'].includes(name)) {
          const joints = { msup: ['^'], msub: ['_'], msubsup: ['_', '^'], mfrac: ['⁄'] }[name]!;
          node.children.filter(isTag).forEach((child, i) => {
            if (i) parts.push(joints[i - 1] ?? ' ');
            walk([child]);
          });
          continue;
        }
        const heading = marked && /^h[1-6]$/.test(name) ? HEADING_MARK : '';
        // 同一行的各格仍在一行，用竖线隔开
        const cell = name === 'td' || name === 'th';
        const block = marked ? !cell && !INLINE_TAGS.has(name) : BLOCK_TAGS.has(name);
        if (block) parts.push(`\n${heading}`);
        if (name === 'sup') mark('^');
        if (name === 'sub') mark('_');
        walk(node.children);
        if (cell) parts.push(marked ? ' ｜ ' : ' ');
        if (block) parts.push(`${heading}\n`);
      }
    }
  };
  walk(parseDocument(html).children as ChildNode[]);
  return parts
    .join('')
    .replace(/[ \u00a0]+/g, ' ')
    .replace(marked ? /(?: ?｜ ?)+(?=\n|$)/g : /$^/, '')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** HTML 里有几张图片；其中的文字不识别 */
export function countHtmlImages(html: string): number {
  const count = (nodes: readonly ChildNode[]): number => nodes.reduce((n, node) => n + (isTag(node) ? (['img', 'svg', 'object', 'canvas'].includes(node.name.toLowerCase()) ? 1 : 0) + count(node.children) : 0), 0);
  return count(parseDocument(html).children as ChildNode[]);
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
