/** 终止以 pid 为首的整个进程组，包括它启动的下级进程。Windows 没有进程组，只终止它自己 */
export function killGroup(pid: number): void {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL');
  } catch {
    // 已经全部退出
  }
}
