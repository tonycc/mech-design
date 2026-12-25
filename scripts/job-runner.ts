// 在子进程里运行后台任务。改代码后，正在运行的任务做完再换新进程；两个进程不同时运行任务
import { type ChildProcess, fork } from 'node:child_process';

/** 子进程加载完发 ready，收到 start 才开始；收到 finish 后做完手上的就退出。发布了新内容时发 published */
export type FromJobs = 'ready' | 'published' | 'done';
export type ToJobs = 'start' | 'finish';

export interface JobRunnerOptions {
  script: string;
  env: NodeJS.ProcessEnv;
  onPublish: () => void;
  say?: (level: 'ok' | 'bad', message: string) => void;
}

export function jobRunner({ script, env, onPublish, say = (level, message) => (level === 'bad' ? console.error : console.log)(message) }: JobRunnerOptions) {
  /** loading 时还没有碰过任务，可以直接结束 */
  let current: { child: ChildProcess; state: 'loading' | 'running' | 'finishing' } | undefined;
  let started = false;
  let stopped = false;

  function launch(renewed: boolean) {
    const child = fork(script, { env });
    const mine: typeof current = (current = { child, state: 'loading' });
    const slow = setTimeout(() => say('bad', '后台任务 10 秒还没有启动好，请检查刚改的代码；保存后会重新启动'), 10_000);
    child.on('message', (message: FromJobs) => {
      // 退出前发布的也要刷新页面，所以不看是不是已经换了进程
      if (message === 'published') onPublish();
      if (message !== 'ready' || current !== mine) return;
      clearTimeout(slow);
      mine.state = 'running';
      tell(child, 'start');
      if (renewed) say('ok', '后台任务已换用新代码');
    });
    child.once('exit', () => {
      clearTimeout(slow);
      if (current !== mine) return;
      current = undefined;
      if (mine.state === 'finishing') launch(true);
      else say('bad', '后台任务已停止。改好代码并保存后会自动重启');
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
      const child = current?.child;
      current = undefined;
      child?.kill('SIGKILL');
    },
  };
}
