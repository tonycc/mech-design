import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SolverManifest } from '@mech-design/shared';
import { killGroup } from './kill-group.ts';
import type { SolverMessage, SolverTask } from './solver-process.ts';

type SelfTest = SolverManifest['solvers'][number]['self_test'];

/** 导入和计算各自的时限 */
export const SOLVER_TIMEOUT_MS = 10_000;
/** 自检容差不得超过期望值的千分之一：期望值写到 4 位有效数字时舍入误差最多 0.05%，放得下，又能拦住明显的计算错误 */
export const MAX_RELATIVE_TOLERANCE = 0.001;
/** 期望值为 0 时没有相对误差可言，只允许浮点舍入 */
export const MAX_ZERO_TOLERANCE = 1e-9;

/** 一个求解器的全部指标共用一个容差，所以逐个指标检查，值小的指标才不会漏过错误 */
export function toleranceProblems({ expected, tolerance }: SelfTest): string[] {
  return Object.entries(expected).flatMap(([metric, value]) => {
    const limit = value === 0 ? MAX_ZERO_TOLERANCE : Math.abs(value) * MAX_RELATIVE_TOLERANCE;
    // 留一点余量，恰好等于上限的不因浮点误差被拒
    if (tolerance <= limit * (1 + 1e-9)) return [];
    const max = Number(limit.toPrecision(12));
    return value === 0
      ? `自检容差 ${tolerance} 过宽：指标 ${metric} 的期望值为 0，容差最多 ${max}；请改小 tolerance，或换一组使期望值不为 0 的输入`
      : `自检容差 ${tolerance} 过宽：指标 ${metric} 的期望值为 ${value}，容差最多 ${max}（期望值的 ${MAX_RELATIVE_TOLERANCE * 100}%）；请改小 tolerance`;
  });
}

/** 返回不通过的原因，通过时返回 undefined */
export async function selfTest(entry: string, test: SelfTest, timeoutMs: number): Promise<string | undefined> {
  if (!existsSync(entry)) return '文件缺失';
  const result = await runSolver({ entry, input: test.input }, timeoutMs);
  if ('failure' in result) return result.failure;
  for (const [metric, value] of Object.entries(result.output)) {
    if (!Number.isFinite(value)) return `自检不通过：solve 返回的 ${metric} 应为有限数值，实际是 ${value}`;
  }
  for (const [metric, expected] of Object.entries(test.expected)) {
    const actual = result.output[metric];
    if (actual === undefined) return `自检不通过：solve 的返回值里没有指标 ${metric}`;
    if (!(Math.abs(Number(actual) - expected) <= test.tolerance)) return `自检不通过：${metric} 应为 ${expected}，算出 ${actual}`;
  }
  return undefined;
}

type Result = Exclude<SolverMessage, { stage: unknown }>;

/** 在子进程里导入并计算。同步死循环只能靠终止进程打断，进程退出后才返回 */
function runSolver(task: SolverTask, timeoutMs: number): Promise<Result> {
  return new Promise((resolve) => {
    // 默认的 JSON 会把 NaN 变成 null，所以用 advanced
    const child = fork(fileURLToPath(new URL('./solver-process.ts', import.meta.url)), [String(process.pid)], {
      // 自成一个进程组，才能连同求解器启动的下级进程一起终止；这样终端的 Ctrl+C 到不了它，由看门狗处理
      detached: process.platform !== 'win32',
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let result: Result | undefined;
    let timer: NodeJS.Timeout | undefined;
    const kill = () => { if (child.pid) killGroup(child.pid); };
    const settle = (r: Result) => {
      clearTimeout(timer);
      result ??= r;
      kill();
    };
    const close = (fallback: string) => {
      clearTimeout(timer);
      process.off('exit', kill);
      // 求解器自行退出时，下级进程可能还在
      kill();
      resolve(result ?? { failure: fallback });
    };
    process.once('exit', kill);
    // 开始导入前也要计时，免得子进程没有启动好就一直等
    timer = setTimeout(() => settle({ failure: `自检出错：子进程 ${SOLVER_TIMEOUT_MS / 1000} 秒没有启动好，已终止；请重试` }), SOLVER_TIMEOUT_MS);
    child.on('message', (message: SolverMessage) => {
      if (!('stage' in message)) return settle(message);
      clearTimeout(timer);
      if (result) return;
      const failure = message.stage === 'loading'
        ? `导入超过 ${timeoutMs / 1000} 秒没有完成，已终止；请检查文件顶层有没有死循环或一直等待的代码`
        : `solve 超过 ${timeoutMs / 1000} 秒没有返回，已终止；请检查有没有死循环或一直不结束的 Promise`;
      timer = setTimeout(() => settle({ failure }), timeoutMs);
    });
    child.once('error', (e) => close(`自检出错：无法启动子进程，${e.message}`));
    child.once('exit', (code, signal) => close(`没有给出结果进程就退出了（${signal ?? `退出码 ${code}`}）；solve 应返回结果，不要结束进程`));
    // 发送失败说明子进程已退出，由 exit 处理
    child.send(task, () => {});
  });
}
