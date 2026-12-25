// 把论文、标准、手册切成能核对出处的几页或几段，并在其中找引文

import { stripBlank, type PageState, type UploadFormat } from '@mech-design/shared';
import { countHtmlImages, extractHtmlText, HEADING_MARK } from './extract-text.ts';
import { type Measure, measures } from './measures.ts';
import type { PageFacts } from './pdf-pages.ts';

/** PDF 的一页；HTML、TXT 没有页码，是同一章节里连续的几行 */
export interface Passage {
  no: number;
  /** HTML 所在章节的标题，同名的已加上第几处 */
  heading: string | null;
  /** HTML 和 TXT：从全文第几行开始。HTML 的一行是一个段落 */
  firstLine: number | null;
  text: string;
}
export type NewPage = Passage & { state: PageState; scanned: boolean; problem: string | null; pictures: boolean };

/** HTML、TXT 每段最多这么多字 */
const PASSAGE_SIZE = 3000;

/** 一行太长时在哪里切开：先找句末，再找空白和逗号，都不能落在一个数量中间 */
function cutAt(line: string): number {
  const window = line.slice(0, PASSAGE_SIZE + 200);
  // 分不清的写法也不切开
  const spots: Measure[] = measures(window);
  const whole = (at: number) => !spots.some((s) => s.at < at && at < s.needs);
  const last = (pattern: RegExp) => [...line.slice(0, PASSAGE_SIZE).matchAll(pattern)].map((m) => m.index + m[0].length).filter((at) => at > PASSAGE_SIZE / 4 && whole(at)).at(-1);
  const found = last(/[。；！？]|[.;!?]\s/g) ?? last(/[\s，、]|,(?!\d)/g);
  if (found) return found;
  // 整段没有空白的，退到两边不都是字母、数字和符号的地方
  for (let at = PASSAGE_SIZE; at > PASSAGE_SIZE / 4; at--) if (whole(at) && !(/[\p{Script=Latin}\p{N}.,+\-−]/u.test(line[at - 1]!) && /[\p{Script=Latin}\p{N}.,+\-−%°]/u.test(line[at]!)) && !/[\uDC00-\uDFFF]/.test(line[at]!)) return at;
  return PASSAGE_SIZE;
}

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
        const end = rest.length <= PASSAGE_SIZE ? rest.length : cutAt(rest);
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

/** 按章节或行切开；images 是其中有几张图片 */
export function readPassages(format: 'html' | 'txt', bytes: Buffer): { pages: NewPage[]; images: number } {
  return {
    pages: textPassages(format, bytes).map((p) => ({ ...p, state: 'ready', scanned: false, problem: null, pictures: false })),
    images: format === 'html' ? countHtmlImages(new TextDecoder('utf-8').decode(bytes)) : 0,
  };
}

type Judged = Pick<NewPage, 'state' | 'scanned' | 'problem' | 'pictures' | 'text'>;
/** 只看这一页，判断它是文字页、扫描页还是空白页。pictures 表示有图片或轮廓，里面的文字没有识别 */
export function judgePage({ text, unusable, pictures, plain, oversized }: PageFacts): Judged {
  const scan: Judged = { state: 'to_scan', scanned: true, problem: null, pictures: false, text: '' };
  const few = stripBlank(text).length < FEW;
  if (oversized && (unusable || few)) return { ...scan, state: 'failed', scanned: false, problem: '页面上的图片超过 1 亿像素，没有识别。请降低分辨率后重新上传' };
  if (unusable) {
    if (!plain) return scan;
    return pictures === 'none' ? { ...scan, state: 'blank', scanned: false } : { ...scan, state: 'failed', scanned: false, problem: '页面上有内容，但画不出来' };
  }
  if (!oversized && (pictures === 'most' || (few && pictures !== 'none'))) return scan;
  return { state: 'ready', scanned: false, problem: null, pictures: pictures !== 'none', text };
}
/** 文字层少于这么多字的，要看图片 */
const FEW = 200;

/** 每页重复的文字（授权声明、水印、页眉页脚）不算正文：去掉以后所剩无几、页面上又有图片的，正文多半在图片里。返回这些页 */
export function onlyRepeated(pages: Pick<NewPage, 'no' | 'text' | 'pictures' | 'state'>[]): number[] {
  const ready = pages.filter((p) => p.state === 'ready');
  // 页码、下载日期各页不同，不看数字
  const linesOf = (text: string) => text.split('\n').map((l) => stripBlank(l).replace(/\d+/g, '')).filter(Boolean);
  const seen = new Map<string, number>();
  for (const p of ready) for (const line of new Set(linesOf(p.text))) seen.set(line, (seen.get(line) ?? 0) + 1);
  const many = Math.max(3, ready.length * 0.3);
  return ready.filter((p) => p.pictures && linesOf(p.text).filter((l) => seen.get(l)! < many).join('').length < FEW).map((p) => p.no);
}

/** 引文在这一页的什么地方，忽略空白差异；text 是原文里对应的一段。出现几次的，先取没有把数量切断的那一处 */
export function locate(page: string, quote: string, spots: Measure[] = []): { at: number; text: string; cut?: string } | undefined {
  const wanted = stripBlank(quote);
  const kept: number[] = [];
  for (let i = 0; i < page.length; i++) if (stripBlank(page[i]!)) kept.push(i);
  const solid = wanted ? kept.map((i) => page[i]).join('') : '';
  let first: { at: number; text: string; cut?: string } | undefined;
  for (let start = wanted ? solid.indexOf(wanted) : -1; start >= 0; start = solid.indexOf(wanted, start + 1)) {
    const at = kept[start]!;
    const end = kept[start + wanted.length - 1]! + 1;
    const cut = cutThrough(page, at, spots) ?? cutThrough(page, end, spots);
    const found = { at, text: page.slice(at, end), ...(cut ? { cut } : {}) };
    if (!cut) return found;
    first ??= found;
  }
  return first;
}
const WORD = /[\p{Script=Latin}\p{Script=Greek}\p{N}]/u;
/** 在这里切开会切断哪个数量或外文词 */
function cutThrough(page: string, at: number, spots: Measure[]): string | undefined {
  const spot = spots.find((s) => s.at < at && at < s.end);
  if (spot) return page.slice(spot.at, spot.end);
  if (at > 0 && at < page.length && WORD.test(page[at - 1]!) && WORD.test(page[at]!)) return (/[\p{Script=Latin}\p{Script=Greek}\p{N}]*$/u.exec(page.slice(Math.max(0, at - 40), at))![0]) + /^[\p{Script=Latin}\p{Script=Greek}\p{N}]*/u.exec(page.slice(at, at + 40))![0];
  // 正负号、± 留在外面的
  if (/\d/.test(page[at] ?? '') && /[±]\s*$/.test(page.slice(Math.max(0, at - 3), at))) return page.slice(page.lastIndexOf('±', at), at + 5);
  return undefined;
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
/** 连着三个以上的写成“2–5” */
export function pageNames(format: UploadFormat, list: number[]): string {
  const runs: number[][] = [];
  for (const no of [...list].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && run.at(-1) === no - 1) run.push(no);
    else runs.push([no]);
  }
  return pageName(format, runs.map((r) => (r.length > 2 ? `${r[0]}–${r.at(-1)}` : r.join('、'))).join('、'));
}
