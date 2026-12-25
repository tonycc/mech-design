// 把论文、标准、手册切成能核对出处的几页或几段，并在其中找引文

import { stripBlank, type PageState, type UploadFormat } from '@mech-design/shared';
import { extractHtmlText, HEADING_MARK, readPdfPages, verifyFileBytes } from './extract-text.ts';

/** PDF 的一页；HTML、TXT 没有页码，是同一章节里连续的几行 */
export interface Passage {
  no: number;
  /** HTML 所在章节的标题，同名的已加上第几处 */
  heading: string | null;
  /** HTML 和 TXT：从全文第几行开始。HTML 的一行是一个段落 */
  firstLine: number | null;
  text: string;
}
export type NewPage = Passage & { state: PageState; scanned: boolean; problem: string | null };

/** HTML、TXT 每段最多这么多字 */
const PASSAGE_SIZE = 3000;

/** 连续的几行切成几段；一行太长的再切开，行号不变 */
function chop(lines: { no: number; text: string }[], heading: string | null, add: (p: Omit<Passage, 'no'>) => void) {
  let start = 0;
  let size = 0;
  const flush = (end: number) => {
    const part = lines.slice(start, end);
    const text = part.map((l) => l.text).join('\n');
    if (text.trim()) add({ heading, firstLine: part[0]!.no, text });
    start = end;
    size = 0;
  };
  lines.forEach((line, i) => {
    if (line.text.length > PASSAGE_SIZE) {
      flush(i);
      for (let rest = line.text; rest; ) {
        // 尽量在句子后面切开
        const end = rest.length <= PASSAGE_SIZE ? rest.length : Math.max(...['。', '. ', '；', '; '].map((s) => rest.lastIndexOf(s, PASSAGE_SIZE - 2) + s.length), PASSAGE_SIZE / 2);
        add({ heading, firstLine: line.no, text: rest.slice(0, end) });
        rest = rest.slice(end);
      }
      start = i + 1;
      return;
    }
    if (size + line.text.length > PASSAGE_SIZE) flush(i);
    size += line.text.length + 1;
  });
  flush(lines.length);
}

function textPassages(format: 'html' | 'txt', bytes: Buffer): Passage[] {
  const source = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  const found: Passage[] = [];
  const add = (p: Omit<Passage, 'no'>) => { found.push({ ...p, no: found.length + 1 }); };
  if (format === 'txt') {
    chop(source.split(/\r\n|\r|\n/).map((text, i) => ({ no: i + 1, text })), null, add);
    return found;
  }
  const seen = new Map<string, number>();
  let heading: string | null = null;
  let lines: { no: number; text: string }[] = [];
  extractHtmlText(source, true).split('\n').filter((l) => l.replaceAll(HEADING_MARK, '').trim()).forEach((raw, i) => {
    const text = raw.replaceAll(HEADING_MARK, '').trim();
    if (raw.startsWith(HEADING_MARK)) {
      chop(lines, heading, add);
      lines = [];
      // # 用来分隔编号和位置
      const name = text.replaceAll('#', '＃').slice(0, 60);
      const nth = (seen.get(name) ?? 0) + 1;
      seen.set(name, nth);
      heading = nth > 1 ? `${name}（第 ${nth} 处）` : name;
    }
    lines.push({ no: i + 1, text });
  });
  chop(lines, heading, add);
  return found;
}

/** 按格式切开并判断每页的情况 */
export async function readDocument(format: UploadFormat, bytes: Buffer): Promise<NewPage[]> {
  verifyFileBytes(format, bytes);
  if (format !== 'pdf') return textPassages(format, bytes).map((p) => ({ ...p, state: 'ready', scanned: false, problem: null }));
  return (await readPdfPages(bytes)).map((page, i) => ({
    no: i + 1, heading: null, firstLine: null, text: page.kind === 'text' ? page.text : '', scanned: page.kind === 'scan',
    state: ({ text: 'ready', scan: 'to_scan', blank: 'blank', broken: 'unclear' } as const)[page.kind], problem: page.kind === 'broken' ? page.problem : null,
  }));
}

/** 引文在这一页的什么地方，忽略空白差异；text 是原文里对应的一段 */
export function locate(page: string, quote: string): { at: number; text: string } | undefined {
  const wanted = stripBlank(quote);
  const kept: number[] = [];
  for (let i = 0; i < page.length; i++) if (stripBlank(page[i]!)) kept.push(i);
  const start = wanted ? kept.map((i) => page[i]).join('').indexOf(wanted) : -1;
  if (start < 0) return undefined;
  const at = kept[start]!;
  return { at, text: page.slice(at, kept[start + wanted.length - 1]! + 1) };
}

/** 出处的写法。PDF 写文件的第几页；HTML 写章节，没有章节的写第几段；TXT 写第几行 */
export function whereOf(format: UploadFormat, page: Passage, spot: { at: number; text: string }): string {
  if (format === 'pdf') return `第 ${page.no} 页`;
  if (page.heading) return `“${page.heading}”一节`;
  const from = page.firstLine! + (page.text.slice(0, spot.at).match(/\n/g) ?? []).length;
  const to = from + (spot.text.match(/\n/g) ?? []).length;
  return `第 ${from === to ? from : `${from}–${to}`} ${format === 'txt' ? '行' : '段'}`;
}
/** 对模型和使用者怎么称呼一页 */
export const pageName = (format: UploadFormat, no: number | string) => (format === 'pdf' ? `第 ${no} 页` : `片段 ${no}`);
export const pageNames = (format: UploadFormat, list: number[]) => pageName(format, list.join('、'));
