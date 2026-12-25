// 在子进程里读 PDF：一页卡住、崩溃或内存过多，只丢这一页，不拖垮门户

import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UserError } from '@mech-design/server';
import type { PdfReply, PdfRequest } from './pdf-child.ts';
import type { PageFacts } from './pdf-pages.ts';

/** 最多这么多页。常见的机械设计手册在 3000 页以内；再多的每次重试都要读很久，拆开上传更稳妥 */
export const MAX_PAGES = 3000;
/** 一页最多读这么久。600 dpi 的 A3 扫描页实测在几秒以内 */
const PAGE_TIMEOUT = 60_000;
const OPEN_TIMEOUT = 60_000;

/** 只是这一页读不了，换一页照常 */
export class PageProblem extends Error {}

export interface PdfLimits { pages?: number; pageTimeout?: number }
export class PdfReader {
  private child: ChildProcess | undefined;
  private id = 0;
  private readonly bytes: Uint8Array;
  private readonly limits: PdfLimits;
  constructor(bytes: Uint8Array, limits: PdfLimits = {}) {
    this.bytes = bytes;
    this.limits = limits;
  }

  /** 打开并返回总页数；页数超过上限的不读 */
  async open(): Promise<number> {
    let count: number;
    try {
      count = await this.start();
    } catch (e) {
      throw e instanceof PageProblem ? new UserError(`无法读取这份 PDF：${e.message}`) : e;
    }
    const most = this.limits.pages ?? MAX_PAGES;
    if (count > most) throw new UserError(`这份 PDF 有 ${count} 页，超过 ${most} 页的上限，没有处理。请拆成几份再上传`);
    return count;
  }
  read = (no: number) => this.page<PageFacts>('read', no);
  /** 文字层，不标上下标 */
  text = (no: number) => this.page<string>('text', no);
  draw = (no: number) => this.page<{ jpeg: Uint8Array; oversized: boolean }>('draw', no);
  close() {
    this.child?.kill('SIGKILL');
    this.child = undefined;
  }

  private async page<T>(what: 'read' | 'text' | 'draw', no: number): Promise<T> {
    // 上一页让子进程退出了，重新打开
    if (!this.child) await this.start();
    return this.ask({ do: what, no }, this.limits.pageTimeout ?? PAGE_TIMEOUT) as Promise<T>;
  }
  private start(): Promise<number> {
    this.close();
    // 不带门户的环境变量，里面有数据库密码和密钥
    const { PATH, HOME, TMPDIR, SystemRoot } = process.env;
    this.child = fork(fileURLToPath(new URL('./pdf-child.ts', import.meta.url)), [], { execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: Object.fromEntries(Object.entries({ PATH, HOME, TMPDIR, SystemRoot }).filter(([, v]) => v !== undefined)) });
    return this.ask({ do: 'open', bytes: this.bytes }, OPEN_TIMEOUT) as Promise<number>;
  }
  private ask(request: { do: 'open'; bytes: Uint8Array } | { do: 'read' | 'text' | 'draw'; no: number }, timeout: number): Promise<unknown> {
    const child = this.child!;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
        child.off('error', onExit);
        settle();
      };
      const lose = (message: string) => finish(() => {
        if (this.child === child) this.close();
        reject(new PageProblem(message));
      });
      const onMessage = (reply: PdfReply) => {
        if (reply.id !== id) return;
        if ('result' in reply) finish(() => resolve(reply.result));
        else finish(() => reject(reply.unavailable ? new UserError(`本机画不出 PDF 页面，没有继续：${reply.problem}。请重新运行 pnpm install 后再试`) : new PageProblem(reply.problem)));
      };
      const onExit = () => lose('读取时占用内存过多或程序出错，已停下');
      const timer = setTimeout(() => lose(`超过 ${Math.round(timeout / 1000)} 秒没有读完`), timeout);
      child.on('message', onMessage);
      child.once('exit', onExit);
      child.once('error', onExit);
      child.send({ id, ...request } satisfies PdfRequest, (e) => { if (e) onExit(); });
    });
  }
}

/** 逐页取出文字层；没有文字层的页为空字符串 */
export async function extractPdfPages(bytes: Buffer): Promise<string[]> {
  const pdf = new PdfReader(bytes);
  try {
    const pages: string[] = [];
    for (let no = 1, count = await pdf.open(); no <= count; no++) {
      try {
        pages.push(await pdf.text(no));
      } catch (e) {
        throw e instanceof PageProblem ? new UserError(`第 ${no} 页读不出来：${e.message}`) : e;
      }
    }
    return pages;
  } finally {
    pdf.close();
  }
}
