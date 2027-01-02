// 按编号取单篇专利页：限速、重试、保存原件并留下记录

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type Db, type FetchSource, findRaw, logFetch, pauseSource, pdfFound, requireFetchSource, reserveFetch, saveRaw } from '@mech-design/server';
import type { FetchedPage, FetchFailure, GetPage } from '../crawler.ts';
import { pdfLinkOf, readPageFacts, readPatentPage } from '../patent-page.ts';

export interface FetchTools { fetch?: typeof fetch; sleep?: (ms: number) => Promise<unknown> }

/** 通用名称，不带项目和使用者的信息 */
export const USER_AGENT = 'Mozilla/5.0 (compatible; patent-page-reader/1.0)';
const TIMEOUT = 30_000;
const LARGEST = 30 * 1024 * 1024;
/** 对方拒绝访问又没说多久时，停一小时 */
const PAUSE = 3600;

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const clock = (d: Date) => d.toLocaleString('zh-CN', { hour12: false });

/** 专利的网页和 PDF 存在哪里，相对于知识库所在的目录 */
export const PATENT_ORIGINALS = 'originals/patents';

/** 先写到旁边再改名，中途退出不会留下半个文件 */
export function writeWhole(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.part`, content);
  renameSync(`${path}.part`, path);
}

interface Options extends FetchTools {
  db: Db;
  root: string;
  jobId: number;
  sources: FetchSource[];
  /** 这个时间以后取过的直接用，中断后不必重来 */
  since: Date;
  /** 验收和测试用：这些专利当作取不到 */
  pretendMissing: ReadonlySet<string>;
}

type Reply = { html: string } | (FetchFailure & { status?: number; pause?: number });

export function pageFetcher({ db, root, jobId, sources, since, pretendMissing, fetch: request = fetch, sleep = delay }: Options): GetPage {
  const ask = async (url: string, publication: string): Promise<Reply> => {
    let response: Response;
    let html: string;
    try {
      response = await request(url, { headers: { 'user-agent': USER_AGENT, accept: 'text/html' }, signal: AbortSignal.timeout(TIMEOUT) });
      if (Number(response.headers.get('content-length') ?? 0) > LARGEST) return { reason: '页面过大', transient: false };
      html = await response.text();
    } catch (e) {
      return { reason: (e as Error).name === 'TimeoutError' ? '等待超过 30 秒没有回应' : '网络连接失败', transient: true };
    }
    const { status } = response;
    const moved = response.url && new URL(response.url).host !== new URL(url).host;
    const wait = response.headers.get('retry-after') ?? '';
    const seconds = /^\d+$/.test(wait) ? Number(wait) : Math.ceil((Date.parse(wait) - Date.now()) / 1000);
    if (status === 429 || status === 403 || moved || (status === 503 && !Number.isNaN(seconds))) {
      return { status, reason: '对方要求停止或放慢访问', transient: true, pause: Math.min(Math.max(seconds || PAUSE, 60), 86_400) };
    }
    if (status === 404 || status === 410) return { status, reason: '数据源没有这一件', transient: false };
    if (!response.ok) return { status, reason: `对方返回错误 ${status}`, transient: true };
    const found = readPageFacts(html).publication;
    if (!found) return { status, reason: '返回的不是专利页', transient: true };
    return found.startsWith(publication) ? { html } : { status, reason: `返回的是 ${found}，不是这一件`, transient: false };
  };

  const keep = async (html: string, publication: string, language: string, source: FetchSource, url: string): Promise<FetchedPage> => {
    const { text } = readPatentPage(html, publication, publication);
    const contentHash = sha(JSON.stringify([text, readPageFacts(html)]));
    const same = (await findRaw(db, publication, language, source.id)).find((r) => r.contentHash === contentHash && existsSync(join(root, r.path)));
    const digest = sha(html);
    const rawFile = same?.path ?? `${PATENT_ORIGINALS}/${publication}.${language}.${digest.slice(0, 8)}.html`;
    if (!same) writeWhole(join(root, rawFile), html);
    await saveRaw(db, { path: rawFile, publication, language, sourceId: source.id, url, sha256: digest, contentHash });
    // 内容没变的网页不再存一份，后来才有的 PDF 地址要另外记下
    const pdf = pdfLinkOf(html);
    if (pdf) await pdfFound(db, publication, pdf);
    return { html, url, rawFile };
  };

  return async (publication, language, index) => {
    const source = sources[index];
    if (!source) return null;
    if (pretendMissing.has(publication)) return { reason: '按 --fail 的要求当作取不到', transient: true };
    const kept = (await findRaw(db, publication, language, source.id)).find((r) => r.checkedAt >= since && existsSync(join(root, r.path)));
    if (kept) return { html: readFileSync(join(root, kept.path), 'utf8'), url: kept.url, rawFile: kept.path };
    const url = `${source.url.replace(/\/+$/, '')}/patent/${encodeURIComponent(publication)}/${language}`;
    for (let attempt = 0; ; attempt++) {
      // 抓取中途停用或改了设置，立即生效
      const { retries } = await requireFetchSource(db, source.id);
      const turn = await reserveFetch(db, source.id);
      if ('pausedUntil' in turn) return { reason: `“${source.name}”暂停抓取，到 ${clock(turn.pausedUntil)} 再试`, transient: true };
      if (turn.waitMs) await sleep(turn.waitMs);
      const reply = await ask(url, publication);
      const ok = 'html' in reply;
      await logFetch(db, { jobId, sourceId: source.id, publication, url, ok, httpStatus: ok ? 200 : (reply.status ?? null), message: ok ? null : reply.reason });
      if (ok) return keep(reply.html, publication, language, source, url);
      if (reply.pause) {
        const until = await pauseSource(db, source.id, reply.pause);
        return { reason: `${reply.reason}，“${source.name}”暂停到 ${clock(until)}`, transient: true };
      }
      if (!reply.transient || attempt >= retries) return { reason: reply.reason, transient: reply.transient };
      // 越往后等得越久
      await sleep(2 ** attempt * 2000);
    }
  };
}
