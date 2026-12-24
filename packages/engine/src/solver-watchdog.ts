import { parentPort, workerData } from 'node:worker_threads';
import { killGroup } from './kill-group.ts';

// 求解器死循环时主线程收不到任何消息，所以在另一个线程里看着：运行检查的进程一旦不在，就终止整个进程组
const parent = workerData as number;

const parentAlive = (): boolean => {
  if (process.ppid !== parent) return false;
  try {
    process.kill(parent, 0);
    return true;
  } catch {
    return false;
  }
};

setInterval(() => {
  if (!parentAlive()) killGroup(process.pid);
}, 200);
parentPort!.postMessage('ready');
