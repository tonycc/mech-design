import { parseArgs } from 'node:util';
import { BusyError, connect, enqueueFetch, listPending, migrateAll, SECRET_VARIABLE, UserError } from '@mech-design/server';
import { checkRequest } from './fetch-family.ts';
import { fetchNow, type JobOptions, type JobResult, retryNow } from './jobs.ts';

const USAGE = `用法：
  pnpm patents:fetch <公开号>   抓取整个家族并发布，再逐件拆解；已在库里的家族同时更新
  pnpm patents:fetch --retry    立即重试没取全的
  加 --fail <公开号> 让这一件当作取不到，用于验收`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { retry: { type: 'boolean', default: false }, fail: { type: 'string', multiple: true, default: [] } },
});

const root = process.cwd();
const { db, close } = connect();
let published = false;
const options: JobOptions = {
  db, root, pretendMissing: values.fail, split: { secret: process.env[SECRET_VARIABLE] },
  onLog: (level, message) => (level === 'bad' ? console.error : console.log)(`  ${message}`),
  onPublish: () => { published = true; },
};
const report = ({ job, state }: JobResult) => {
  if (state !== 'failed') return;
  console.error(`${job.request} 没有完成。排除问题后，在门户的“专利抓取”页点“重试”，会从出错的那一步继续（须开着 pnpm dev）`);
  process.exitCode = 1;
};
try {
  if (values.retry ? positionals.length : positionals.length !== 1) throw new UserError(USAGE);
  await migrateAll(db, { collection: true });
  if (values.retry) {
    const results = await retryNow(options);
    if (!results.length) console.log('没有需要重试的');
    results.forEach(report);
  } else {
    try {
      report(await fetchNow(options, positionals[0]!));
    } catch (e) {
      if (!(e instanceof BusyError) || values.fail.length) throw e;
      const number = checkRequest(positionals[0]!);
      if (!(await enqueueFetch(db, number))) throw new UserError(`${number} 已经在排队或处理`);
      console.log('正在抓取或改动记录，已排队，前面的结束后自动开始（须开着 pnpm dev），可在门户的“专利抓取”页查看');
    }
  }
  for (const p of await listPending(db)) console.log(`待重试  ${p.publication}  已失败 ${p.failures} 次，${p.nextTryAt.toLocaleString('zh-CN', { hour12: false })} 之后自动重试（须开着 pnpm dev）：${p.reason}`);
  if (published) console.log('已写入数据库，刷新门户即可看到');
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await close();
}
