// 另存专利 PDF：按已存网页上的地址去取，不重新请求专利页。只供阅读，取不到也不影响解析和拆解

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type Db, type FetchSource, logFetch, patentSources, pauseSource, pdfAbsent, pdfDue, pdfFailed, pdfPostponed, pdfSaved, readPdfs, requireFetchSource, reserveFetch, UserError,
} from '@mech-design/server';
import { COMMON, type Family } from '../library.ts';
import { pdfLinkOf } from '../patent-page.ts';
import { type FetchTools, USER_AGENT, writeWhole } from './page-fetcher.ts';

/** 专利站把 PDF 放在这里。地址来自外面的网页，别处的一律不取，免得请求到内网 */
const PDF_HOST = 'patentimages.storage.googleapis.com';
const TIMEOUT = 120_000;
const LARGEST = 100 * 1024 * 1024;
/** 对方要求放慢又没说多久时，停一小时 */
const PAUSE = 3600;
/** 连不上时，过这么多秒再试 */
const OFFLINE = 3600;

interface Reply { bytes?: Buffer; reason?: string; transient?: boolean; status?: number; pause?: number; /** 连不上，再试别的也一样 */ offline?: boolean; /** 等了很久，这次不再试，也不接着取别的，免得一直占着任务 */ slow?: boolean }

/** 边收边数，太大的不收完 */
async function readBody(response: Response): Promise<Buffer | null> {
  if (Number(response.headers.get('content-length') ?? 0) > LARGEST) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > LARGEST) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function download(request: typeof fetch, url: string): Promise<Reply> {
  let status: number | undefined;
  try {
    const response = await request(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/pdf' }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
    ({ status } = response);
    const wait = response.headers.get('retry-after') ?? '';
    const seconds = /^\d+$/.test(wait) ? Number(wait) : Math.ceil((Date.parse(wait) - Date.now()) / 1000);
    if (status !== 200) await response.body?.cancel();
    if (status === 429 || (status === 503 && !Number.isNaN(seconds))) return { status, reason: '对方要求放慢访问', transient: true, pause: Math.min(Math.max(seconds || PAUSE, 60), 86_400) };
    // 文件不存在时对方也回 403，不能像专利页那样当作拒绝访问而暂停整个数据源
    if ([403, 404, 410].includes(status)) return { status, reason: '数据源上没有这个文件', transient: false };
    if (status >= 300 && status < 400) return { status, reason: '对方换了地址', transient: false };
    if (status !== 200) return { status, reason: `对方返回错误 ${status}`, transient: true };
    const bytes = await readBody(response);
    if (!bytes) return { status, reason: '文件超过 100 MB', transient: false };
    return bytes.subarray(0, 1024).includes('%PDF-') ? { status, bytes } : { status, reason: '返回的不是 PDF', transient: true };
  } catch (e) {
    const slow = (e as Error).name === 'TimeoutError';
    return { ...(status ? { status } : {}), reason: slow ? '等待超过 2 分钟没有取完' : '网络连接失败', transient: true, offline: !status, slow };
  }
}

const allowed = (link: string, source: FetchSource): URL | null => {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  return url.protocol === 'https:' && !url.username && (url.host === PDF_HOST || url.host === new URL(source.url).host) ? url : null;
};

/** 已取到原文、原件是网页而且还在的。上传的 PDF 和 TXT 本来就看原件 */
const pagesOf = (root: string, { packageId, patents }: Family) =>
  patents.flatMap(({ record }) => {
    const raw = record.raw_file;
    if (record.parse_state === 'not_fetched' || !raw || !/\.html$/i.test(raw) || raw.split('/').includes('..')) return [];
    const page = /^(?:common|domains)\//.test(raw) ? raw : `${packageId === COMMON ? COMMON : `domains/${packageId}`}/${raw}`;
    return existsSync(join(root, page)) ? [{ publication: record.effective_publication, page, known: null as string | null }] : [];
  });

/** 还要取 PDF 的。force 为假时不含已知没有的，和还没到时间再试的 */
export async function awaitingPdf(db: Db, root: string, family: Family, force = false) {
  const pages = pagesOf(root, family);
  const rows = await readPdfs(db, pages.map((p) => p.publication));
  return pages.map((p) => ({ ...p, known: rows.get(p.publication)?.url ?? null })).filter(({ publication, known }) => {
    const row = rows.get(publication);
    if (!row) return true;
    if (row.path) return !existsSync(join(root, row.path));
    return force || (known !== null && pdfDue(row));
  });
}

export interface PdfResult { saved: string[]; absent: string[]; failed: { publication: string; reason: string }[]; /** 提前停下的原因，其余的由后台再补 */ stopped?: string; left: number }

/** alive 在每次请求前确认还占着任务；失效时抛错，其余问题都写在结果里 */
export async function savePdfs(
  { db, root, jobId, tools: { fetch: request = fetch, sleep = delay } = {}, alive, onSaved }: { db: Db; root: string; jobId: number; tools?: FetchTools | undefined; alive: () => void; onSaved?: () => unknown },
  family: Family,
  force = false,
): Promise<PdfResult> {
  const result: PdfResult = { saved: [], absent: [], failed: [], left: 0 };
  const waiting = await awaitingPdf(db, root, family, force);
  const rawDir = `${family.packageId === COMMON ? COMMON : `domains/${family.packageId}`}/raw/patents`;
  const one = async ({ publication, page, known }: (typeof waiting)[number]): Promise<string | undefined> => {
    // 内容没变的网页不会再存，后来抓取时见到的地址更新
    const link = known ?? pdfLinkOf(readFileSync(join(root, page), 'utf8'));
    if (!link) {
      await pdfAbsent(db, publication);
      result.absent.push(publication);
      return undefined;
    }
    const fail = async (reason: string, transient: boolean) => {
      await pdfFailed(db, publication, { url: link, reason, transient });
      result.failed.push({ publication, reason });
    };
    const postpone = async (reason: string, seconds: number, unreachable: boolean) => {
      await pdfPostponed(db, publication, { url: link, reason, seconds, unreachable });
      result.failed.push({ publication, reason });
    };
    const [source] = await patentSources(db);
    const url = allowed(link, source!);
    if (!url) {
      await fail('PDF 的地址不在专利站，没有去取', false);
      return undefined;
    }
    for (let attempt = 0; ; attempt++) {
      const { retries } = await requireFetchSource(db, source!.id);
      const turn = await reserveFetch(db, source!.id);
      if ('pausedUntil' in turn) return `“${source!.name}”暂停抓取`;
      if (turn.waitMs) await sleep(turn.waitMs);
      alive();
      const { bytes, reason = '', transient = false, status, pause, offline, slow } = await download(request, url.href);
      await logFetch(db, { jobId, sourceId: source!.id, publication, url: url.href, ok: Boolean(bytes), httpStatus: status ?? null, message: bytes ? null : reason });
      if (bytes) {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const path = `${rawDir}/${publication}.${sha256.slice(0, 8)}.pdf`;
        try {
          writeWhole(join(root, path), bytes);
        } catch (e) {
          await fail(`没有存下来（${(e as NodeJS.ErrnoException).code ?? (e as Error).message}）`, true);
          return undefined;
        }
        await pdfSaved(db, publication, { path, sha256, url: url.href });
        result.saved.push(publication);
        await onSaved?.();
        return undefined;
      }
      if (pause) {
        await pauseSource(db, source!.id, pause);
        await postpone(reason, pause, false);
        return `“${source!.name}”${reason}`;
      }
      if (!transient || slow || attempt >= retries) {
        await (offline ? postpone(reason, OFFLINE, true) : fail(reason, transient));
        return offline || slow ? reason : undefined;
      }
      await sleep(2 ** attempt * 2000);
    }
  };
  for (const [i, patent] of waiting.entries()) {
    alive();
    let stopped: string | undefined;
    try {
      stopped = await one(patent);
    } catch (e) {
      // 数据源在中途停用
      if (!(e instanceof UserError)) throw e;
      alive();
      stopped = e.message;
    }
    if (stopped) {
      const done = result.saved.length + result.absent.length + result.failed.length;
      return { ...result, stopped, left: waiting.length - Math.max(done, i) };
    }
  }
  return result;
}
