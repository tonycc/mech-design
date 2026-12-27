// 门户的后台任务，由 portal.ts 启动；代码改动后做完手上的任务，再换新进程
import { setTimeout as sleep } from 'node:timers/promises';
import { BusyError, connect, SECRET_VARIABLE } from '@mech-design/server';
import { BACKGROUND_KINDS, type BackgroundKind } from '@mech-design/shared';
import { type JobOptions, runBackground, runNext } from '@mech-design/wiki-compiler';
import type { FromJobs, ToJobs } from './job-runner.ts';

const root = process.env.LIBRARY_ROOT;
if (!root) throw new Error('没有指明记录所在的目录。后台任务由 pnpm dev 启动，不单独运行');
const finishing = new AbortController();
const { signal } = finishing;
const tell = (message: FromJobs, sent = () => {}) => void process.send?.(message, sent);

/** 运行排队的任务，并把到时间的自动重试和定期任务排上队 */
async function runJobs(root: string) {
  let last = '';
  const nextAt: Record<BackgroundKind, number> = { references: 0, retry: 0, schedule: 0, publish: 0, knowledge: 0 };
  while (!signal.aborted) {
    let ran = false;
    const { db, close } = connect();
    try {
      const options: JobOptions = {
        db, root, split: { secret: process.env[SECRET_VARIABLE] },
        onLog: (level, message, job) => (level === 'bad' ? console.error : console.log)(`任务 ${job.request}  ${message}`),
        onPublish: () => tell('published'),
      };
      for (const kind of BACKGROUND_KINDS) {
        if (signal.aborted) break;
        if (Date.now() < nextAt[kind]) continue;
        const ok = await runBackground(options, kind);
        // 自动重试和重新提炼要读全部记录，出错的也不会马上恢复，都不必太频繁
        if (!ok || kind === 'retry' || kind === 'knowledge') nextAt[kind] = Date.now() + 60_000;
      }
      if (!signal.aborted) ran = Boolean(await runNext(options));
      last = '';
    } catch (e) {
      // 过几秒就会再试，同样的错误只说一次；换了新代码仍然出错的再说一次，免得以为改好了。锁被占用时等着就行
      const message = (e as Error).message;
      if (!(e instanceof BusyError) && message !== last) console.error(`任务没有运行：${message}`);
      last = message;
    } finally {
      await close();
    }
    if (!ran) await sleep(3000, undefined, { signal }).catch(() => {});
  }
  // 等前面的消息都发出去再退出
  tell('done', () => process.exit());
}

process.on('message', (message: ToJobs) => {
  if (message === 'start') void runJobs(root);
  else finishing.abort();
});
// 门户被强行结束时跟着退出，不留在后台
process.on('disconnect', () => process.exit());
// 按 Ctrl+C 时由 portal.ts 统一结束
process.on('SIGINT', () => {});
tell('ready');
