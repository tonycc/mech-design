// 门户的后台任务。开发环境由 portal.ts 启动，代码改动后做完手上的任务，再换新进程；安装后单独运行，由 Docker 重新启动
import { setTimeout as sleep } from 'node:timers/promises';
import { BusyError, connect, SECRET_VARIABLE } from '@mech-design/server';
import { BACKGROUND_KINDS, type BackgroundKind } from '@mech-design/shared';
import { type JobOptions, runBackground, runNext } from '@mech-design/wiki-compiler';
import type { FromJobs, ToJobs } from './job-runner.ts';
import { useProxy } from './outbound.ts';

const root = process.env.LIBRARY_ROOT;
if (!root) throw new Error('没有设置 LIBRARY_ROOT，即知识文件所在的目录');
const finishing = new AbortController();
const { signal } = finishing;
/** 由 portal.ts 启动的才有 */
const parent = process.send?.bind(process);
const tell = (message: FromJobs, sent = () => {}) => (parent ? void parent(message, sent) : sent());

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

useProxy();
process.on('message', (message: ToJobs) => {
  if (message === 'start') void runJobs(root);
  else finishing.abort();
});
// 门户被强行结束时跟着退出，不留在后台
process.on('disconnect', () => process.exit());
if (parent) {
  // 按 Ctrl+C 时由 portal.ts 统一结束
  process.on('SIGINT', () => {});
  tell('ready');
} else {
  // 做完手上的任务再退出；Docker 等不及强行结束的，下次启动后接着做
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => finishing.abort());
  console.log('后台任务已启动');
  void runJobs(root);
}
