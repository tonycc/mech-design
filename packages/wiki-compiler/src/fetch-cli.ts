import { parseArgs } from 'node:util';
import { BusyError, connect, enqueueFetch, listPending, listUnplaced, migrateAll, SECRET_VARIABLE, UserError } from '@mech-design/server';
import { loadLibrary } from './commit-records.ts';
import { checkRequest } from './fetch-family.ts';
import { fetchNow, type JobOptions, type JobResult, retryNow } from './jobs.ts';

const USAGE = `用法：
  pnpm patents:fetch <公开号>                                 列出整个家族；已在库里的家族同时更新
  pnpm patents:fetch <公开号> --domain <品类>                    新家族由大模型标注部位后写入并发布，再逐件拆解
  加 --slots <部位,部位> 自己指明部位，先发布再拆解
  pnpm patents:fetch --retry                                  立即重试没取全的
  加 --fail <公开号> 让这一件当作取不到，用于验收`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { domain: { type: 'string' }, slots: { type: 'string' }, retry: { type: 'boolean', default: false }, fail: { type: 'string', multiple: true, default: [] } },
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
  if (values.retry ? positionals.length || values.domain || values.slots : positionals.length !== 1) throw new UserError(USAGE);
  await migrateAll(db, { collection: true });
  if (values.retry) {
    const results = await retryNow(options);
    if (!results.length) console.log('没有需要重试的');
    results.forEach(report);
  } else {
    const slots = values.slots?.split(',').map((s) => s.trim()).filter(Boolean);
    const place = { ...(values.domain ? { domain: values.domain } : {}), ...(slots ? { slots } : {}) };
    try {
      const result = await fetchNow(options, positionals[0]!, place);
      report(result);
      if (result.state === 'needs_slots' && !values.domain) console.log('这是新家族，还没有写入。请加上 --domain 再运行一次；一天内不会重新抓取');
    } catch (e) {
      if (!(e instanceof BusyError) || values.fail.length) throw e;
      const number = checkRequest(await loadLibrary({ db, root }), positionals[0]!, place);
      if (!(await enqueueFetch(db, number, place))) throw new UserError(`${number} 已经在处理，这次指明的品类和部位没有采用。请等它结束后再运行一次`);
      console.log('正在抓取或改动记录，已排队，前面的结束后自动开始（须开着 pnpm dev），可在门户的“专利抓取”页查看');
    }
  }
  for (const u of await listUnplaced(db)) console.log(`待处理  ${u.request}  ${u.title}：${u.reason}，没有写入。请运行 pnpm patents:fetch ${u.request} --domain ${u.domainId} --slots <部位>`);
  for (const p of await listPending(db)) console.log(`待重试  ${p.publication}  已失败 ${p.failures} 次，${p.nextTryAt.toLocaleString('zh-CN', { hour12: false })} 之后自动重试（须开着 pnpm dev）：${p.reason}`);
  if (published) console.log('已写入数据库，刷新门户即可看到');
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await close();
}
