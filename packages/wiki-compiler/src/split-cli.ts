import { parseArgs } from 'node:util';
import { connect, enqueueExtraction, migrateAll, SECRET_VARIABLE, UserError } from '@mech-design/server';
import { withRecords } from './commit-records.ts';
import { familiesOf } from './jobs.ts';
import { readLibrary } from './library.ts';
import type { Spoil } from './split-claims.ts';
import { splitWaiting } from './split-family.ts';
import { showSplit, showStep } from './split-report.ts';
import { importLibrary } from './sync-index.ts';

const USAGE = `用法：
  pnpm patents:split                     拆解全部还没拆的专利，补标没有标完的部位；以前没有通过的除外
  pnpm patents:split <公开号或家族编号>    只拆这些，以前没有通过的重新拆
  加 --spoil missing 故意漏拆一条，加 --spoil dependent 故意混入从属特征，用于验收；默认只改坏第一次，再加 --always 每次都改坏`;

const { values, positionals } = parseArgs({ allowPositionals: true, options: { spoil: { type: 'string' }, always: { type: 'boolean', default: false } } });
const root = process.cwd();
const { db, close } = connect();
let written = false;
let split: string[] = [];
try {
  const { spoil: kind, always } = values;
  if ((kind !== undefined && kind !== 'missing' && kind !== 'dependent') || (always && !kind)) throw new UserError(USAGE);
  // 免得把整个库都标成没有通过
  if (kind && !positionals.length) throw new UserError('加 --spoil 时须指明公开号或家族编号');
  await migrateAll(db, { collection: true });
  const spoil: Spoil | undefined = kind && { kind, always };
  const result = await splitWaiting({ db, root, secret: process.env[SECRET_VARIABLE], spoil, onStep: showStep, onWrite: () => { written = true; } }, positionals, positionals.length > 0);
  split = result.done;
  if (![result.done, result.failed, result.unlabelled, result.skipped].some((x) => x.length) && !result.error) console.log('没有等待拆解的专利');
  if (!showSplit(result)) process.exitCode = 1;
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  if (written) {
    try {
      await withRecords({ db, root }, () => importLibrary(db, readLibrary(root)), 10_000);
      console.log('已写入 records/ 并发布，刷新门户即可看到');
      await enqueueExtraction(db, familiesOf(readLibrary(root), split));
    } catch (e) {
      console.error(`记录已写入，但没有发布：${(e as Error).message}\n排除问题后运行 pnpm records:import`);
      process.exitCode = 1;
    }
  }
  await close();
}
