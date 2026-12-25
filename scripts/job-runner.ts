// 在子进程里运行后台任务。改代码后，正在运行的任务做完再换新进程；两个进程不同时运行任务
import { type ChildProcess, fork } from 'node:child_process';

/** 子进程加载完发 ready，收到 start 才开始；收到 finish 后做完手上的就退出。发布了新内容时发 published */
export type FromJobs = 'ready' | 'published' | 'done';
export type ToJobs = 'start' | 'finish';

/** 运行中意外退出的（如数据库断开），接连重启这么多次还不行就停下 */
const MAX_RESTARTS = 3;
/** 运行了这么久才退出的，不算接连 */
const STEADY = 60_000;

export interface JobRunnerOptions {
  script: string;
  env: NodeJS.ProcessEnv;
  onPublish: () => void;
  /** 意外退出后隔多少毫秒重启 */
  restartMs?: number;
  say?: (level: 'ok' | 'bad', message: string) => void;
}

export function jobRunner({ script, env, onPublish, restartMs = 5000, say = (level, message) => (level === 'bad' ? console.error : console.log)(message) }: JobRunnerOptions) {
  /** loading 时还没有碰过任务，可以直接结束 */
  let current: { child: ChildProcess; state: 'loading' | 'running' | 'finishing' } | undefined;
  let started = false;
  let stopped = false;
  let restarts = 0;
  let restart: NodeJS.Timeout | undefined;

  function launch(renewed: boolean) {
    let since = Date.now();
    const child = fork(script, { env });
    const mine: typeof current = (current = { child, state: 'loading' });
    const slow = setTimeout(() => say('bad', '后台任务 10 秒还没有启动好，请检查刚改的代码；保存后会重新启动'), 10_000);
    child.on('message', (message: FromJobs) => {
      // 退出前发布的也要刷新页面，所以不看是不是已经换了进程
      if (message === 'published') onPublish();
      if (message !== 'ready' || current !== mine) return;
      clearTimeout(slow);
      mine.state = 'running';
      since = Date.now();
      tell(child, 'start');
      if (renewed) say('ok', '后台任务已换用新代码');
    });
    child.once('exit', () => {
      clearTimeout(slow);
      if (current !== mine) return;
      current = undefined;
      if (mine.state === 'finishing') return launch(true);
      if (mine.state === 'running' && Date.now() - since >= STEADY) restarts = 0;
      // 加载时就退出的是代码写错，重启也没用
      if (mine.state === 'running' && restarts < MAX_RESTARTS) {
        restarts++;
        say('bad', `后台任务意外停止，${restartMs / 1000} 秒后自动重启`);
        restart = setTimeout(() => launch(false), restartMs);
      } else say('bad', '后台任务已停止。改好代码并保存后会自动重启');
    });
  }
  /** 对方刚好退出时发不出去，由 exit 处理 */
  const tell = (child: ChildProcess, message: ToJobs) => void child.send(message, () => {});

  return {
    start() {
      if (stopped) return;
      started = true;
      launch(false);
    },
    /** 代码有改动。启动以前的改动不用管，启动时读到的就是新的 */
    reload() {
      if (!started || stopped || current?.state === 'finishing') return;
      clearTimeout(restart);
      restarts = 0;
      if (current?.state !== 'running') {
        const loading = current?.child;
        current = undefined;
        loading?.kill('SIGKILL');
        return launch(true);
      }
      const { child } = current;
      current.state = 'finishing';
      tell(child, 'finish');
      const waiting = setTimeout(() => say('ok', '正在运行的任务做完后，换用新代码'), 1000);
      child.once('exit', () => clearTimeout(waiting));
    },
    /** 立即结束，没有做完的任务下次启动后继续 */
    stop() {
      stopped = true;
      clearTimeout(restart);
      const child = current?.child;
      current = undefined;
      child?.kill('SIGKILL');
    },
  };
}
