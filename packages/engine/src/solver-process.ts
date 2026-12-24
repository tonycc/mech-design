import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Solve } from '@mech-design/shared';
import { killGroup } from './kill-group.ts';

// 在单独的子进程里运行一个求解器，由 self-test.ts 启动和终止，参数是启动它的进程号

export interface SolverTask {
  entry: string;
  input: Record<string, unknown>;
}
/** 数值以外的返回值只带回文字说明：函数等内容不能跨进程传递 */
export type SolverMessage =
  | { stage: 'loading' | 'solving' }
  | { failure: string }
  | { output: Record<string, number | string> };

const send = (message: SolverMessage) => new Promise<void>((done) => process.send!(message, () => done()));
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const describe = (value: unknown): string => {
  if (value === null || value === undefined || typeof value === 'number') return String(value);
  if (typeof value === 'string') return `文字 ${JSON.stringify(value)}`;
  return Array.isArray(value) ? '数组' : `${typeof value} 类型的值`;
};

async function run({ entry, input }: SolverTask): Promise<SolverMessage> {
  // 看门狗就绪后才导入：求解器一旦死循环，就来不及再启动
  await watching;
  await send({ stage: 'loading' });
  const { solve } = (await import(pathToFileURL(entry).href)) as { solve?: Solve };
  if (typeof solve !== 'function') return { failure: '没有导出 solve 函数' };
  // 等消息发出再计算：solve 可能一直占住线程
  await send({ stage: 'solving' });
  const output: unknown = await solve(input);
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    return { failure: `solve 应返回“指标编号 → 数值”的对象，实际返回 ${describe(output)}` };
  }
  return { output: Object.fromEntries(Object.entries(output).map(([k, v]) => [k, typeof v === 'number' ? v : describe(v)])) };
}

const watchdog = new Worker(new URL('./solver-watchdog.ts', import.meta.url), { workerData: Number(process.argv[2]) });
// 立即开始等：就绪的消息可能比任务先到，到时再等就错过了
const watching = once(watchdog, 'message');

const fail = (e: unknown) => send({ failure: `自检出错：${reason(e)}` });
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
process.on('disconnect', () => killGroup(process.pid));
// 一直监听，进程才不会在结果未定时自行退出；结束由父进程负责
process.on('message', (task: SolverTask) => void run(task).then(send, fail));
