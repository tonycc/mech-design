// 安装脚本恢复备份、升级没有成功要退回时用：restore.ts <名称>。--check 只核对备份是否完整，不改动任何东西，也不需要数据库
import { describeError, UserError } from '@mech-design/server';
import { checkBackup, restoreBackup } from '@mech-design/wiki-compiler';
import { backupOwner } from './backup-place.ts';

const args = process.argv.slice(2);
const check = args.includes('--check');
const name = args.find((a) => a !== '--check');
const { BACKUP_STORE: dir, LIBRARY_ROOT: root, DATABASE_URL: databaseUrl, RESTORE_CERTS: certs } = process.env;
if (!name || !dir) throw new Error('用法：restore.ts [--check] <备份名称>，并设置 BACKUP_STORE');
try {
  if (check) await checkBackup(dir, name);
  else {
    if (!root || !databaseUrl) throw new Error('没有设置 LIBRARY_ROOT 或 DATABASE_URL');
    const { patents, knowledge, originals, notes } = await restoreBackup({ dir, name, root, certs, databaseUrl, owner: backupOwner() });
    console.log(`专利 ${patents} 件、设计知识与结构 ${knowledge} 条、原件 ${originals} 个`);
    for (const n of notes) console.log(n);
  }
} catch (e) {
  console.error(e instanceof UserError ? e.message : describeError(e));
  process.exitCode = 1;
}
