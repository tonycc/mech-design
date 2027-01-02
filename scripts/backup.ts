// mech-design backup 和升级前用：立即备份一次，显示名称。--check 只看能不能备份，以及这一版程序能不能用现有的数据库；--claim 以后由这套环境用这个备份位置；--list 列出已有的
import { accessSync, constants } from 'node:fs';
import { appliedMigrations, connect, describeError, isNewer, isTooOld, TOO_OLD, UserError } from '@mech-design/server';
import { claimPlace, databaseName, listBackups, needRestoreSpace, readManifest, takeBackup } from '@mech-design/wiki-compiler';
import { backupPlace } from './backup-place.ts';

const [option] = process.argv.slice(2);
const root = process.env.LIBRARY_ROOT;
const place = backupPlace();
if (!root || !place) throw new Error('没有设置 LIBRARY_ROOT 或 BACKUP_STORE');
const { db, close } = connect();
try {
  if (option === '--list') {
    for (const name of listBackups(place.dir)) console.log(`${name}  ${readManifest(place.dir, name).version}`);
  } else if (option === '--claim') {
    await claimPlace(place);
  } else if (option === '--check') {
    const applied = await appliedMigrations(db);
    if (isTooOld(applied)) throw new UserError(TOO_OLD);
    if (isNewer(applied)) throw new UserError('现有的数据来自更新的版本，不能换成这一版');
    await needRestoreSpace(db, databaseName(place.databaseUrl), root);
    listBackups(place.dir);
    try {
      accessSync(place.dir, constants.W_OK);
    } catch {
      throw new UserError('备份位置不能写入，请运行 mech-design backup-dir <目录> 换一个');
    }
  } else {
    // 正在运行的抓取可能要几分钟
    console.log(await takeBackup({ db, root, place }, 30 * 60_000));
  }
} catch (e) {
  console.error(e instanceof UserError ? e.message : describeError(e));
  process.exitCode = 1;
} finally {
  await close();
}
