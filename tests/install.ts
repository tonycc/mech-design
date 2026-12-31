// 运行 deploy/install.sh 的测试共用：每条用例一个临时目录，docker 等命令都是假的
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';

export const SCRIPT = join(import.meta.dirname, '../deploy/install.sh');
const SERVER = join(import.meta.dirname, '../deploy/server');
export let root: string;
export let dir: string;

/** 假的命令。macOS 对每个新写出的可执行文件第一次运行时要检查半秒以上，所以整个文件只写一份，各用例链接过去，从自己的目录读取该怎么应答 */
const FAKES: Record<string, string> = {
  // 只认安装脚本用到的命令
  docker: `#!/bin/sh
root=\${0%/bin/*}
echo "$*" >>"$root/calls"
echo "\${DB_PASSWORD-}\${DATA_DIR-}\${PROJECT-}\${COMPOSE_PROJECT_NAME-}" >>"$root/leaked"
case "$*" in
  version*) cat "$root/docker-version" ;;
  *'cat '*'/compose.yaml') cat '${SERVER}/compose.yaml' ;;
  *'cat '*'/mech-design') cat '${SERVER}/mech-design' ;;
  *' up '*' db') ;;
  *'stop -t 3600 jobs') while [ -e "$root/busy" ]; do sleep 0.1; done ;;
  *'--status running'*) [ ! -e "$root/unstoppable" ] || echo portal ;;
  *'select exists'*) [ ! -e "$root/accounts" ] || echo t ;;
  *' up '*) [ ! -e "$root/broken" ] && ! grep -qs "^IMAGE='bad'" "$3" ;;
  *'ps -aq jobs') echo jobs ;;
  inspect*) if [ -e "$root/jobs-broken" ]; then echo 'true 3'; else echo 'true 0'; fi ;;
  *'backup.ts --check') [ ! -e "$root/newer" ] || { echo '现有的数据来自更新的版本' >&2; exit 1; } ;;
  *backup.ts) [ ! -e "$root/full" ] || { echo '备份位置的硬盘满了' >&2; exit 1; }; echo 20261228-020005 ;;
  *'restore.ts --check '*) [ ! -e "$root/damaged" ] || { echo '备份不完整' >&2; exit 1; } ;;
  *restore.ts*) [ ! -e "$root/stuck" ] || { echo '数据库没有恢复' >&2; exit 1; } ;;
  *setup-code.ts) echo ABCD-EFGH-JKMN-PQRS ;;
esac
`,
  // 免得结果随本机的硬盘变化
  df: `#!/bin/sh
echo head
echo "disk 1 1 $(($(cat "\${0%/bin/*}/disk-gb") * 1048576)) 1% /"
`,
  curl: `#!/bin/sh
case "$*" in *"$(cat "\${0%/bin/*}/blocked")"*) exit 7 ;; esac
exit 0
`,
};
let fakes: string;
export const fake = (name: string) => symlinkSync(join(fakes, name), join(root, 'bin', name));
export const docker = (version: string) => writeFileSync(join(root, 'docker-version'), `${version}\n`);
export const disk = (gb: string) => writeFileSync(join(root, 'disk-gb'), gb);
export const run = (args: string[] = [], script = readFileSync(SCRIPT, 'utf8'), env: Record<string, string> = {}, net = ['--skip-net-check']) => {
  const r = spawnSync('sh', ['-s', '--', '--yes', ...net, '--image', 'example', '--dir', dir, '--port', '48123', ...args], { input: script, encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root, MECH_BIN_DIR: join(root, 'bin'), MECH_SETTLE: '0.2', ...env } });
  return { status: r.status, text: r.stdout + r.stderr };
};
export const settings = () => readFileSync(join(dir, '.env'), 'utf8');

export const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
export const manage = (...args: string[]) => {
  const r = spawnSync(join(dir, 'mech-design'), args, { encoding: 'utf8', env: { PATH: `${root}/bin:/usr/bin:/bin` } });
  return { status: r.status, text: r.stdout + r.stderr };
};
export const mark = (name: string) => writeFileSync(join(root, name), '');

/** 在测试文件开头调用一次 */
export function useInstaller() {
  // 每条都要启动很多子进程，机器忙时很慢
  vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
  beforeAll(() => {
    fakes = mkdtempSync(join(tmpdir(), 'mech-fakes-'));
    for (const [name, text] of Object.entries(FAKES)) writeFileSync(join(fakes, name), text, { mode: 0o755 });
  });
  afterAll(() => rmSync(fakes, { recursive: true, force: true }));
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mech-install-'));
    dir = join(root, 'srv/mech');
    mkdirSync(join(root, 'bin'));
    fake('docker');
    fake('df');
    docker('27.1.0');
    disk('100');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });
}
