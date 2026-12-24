import { parseArgs } from 'node:util';
import { connect, listPending, listUnplaced, migrateAll, SECRET_VARIABLE, UserError } from '@mech-design/server';
import type { Member } from './crawler.ts';
import { fetchFamily, retryMissing } from './fetch-family.ts';
import { readLibrary } from './library.ts';
import { splitWaiting } from './split-family.ts';
import { showSplit, showStep } from './split-report.ts';
import { importLibrary } from './sync-index.ts';

const USAGE = `用法：
  pnpm patents:fetch <公开号>                                 列出整个家族；已在库里的家族同时更新
  pnpm patents:fetch <公开号> --domain <品类>                    新家族由大模型拆解要件、标注部位，再写入并发布
  加 --slots <部位,部位> 自己指明部位，先发布再拆解
  pnpm patents:fetch --retry                                  立即重试没取全的
  加 --fail <公开号> 让这一件当作取不到，用于验收`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { domain: { type: 'string' }, slots: { type: 'string' }, retry: { type: 'boolean', default: false }, fail: { type: 'string', multiple: true, default: [] } },
});

const OUTCOME: Record<Member['outcome'], string> = { complete: '已取到', no_description: '说明书不全', failed: '解析失败', not_fetched: '未取到原文' };
const show = (m: Member) => console.log(`  ${OUTCOME[m.outcome]}  ${m.effective}  ${m.docId}${m.problems.length && m.outcome !== 'complete' ? `  ${m.problems.join('；')}` : ''}`);

const root = process.cwd();
const { db, close } = connect();
let written = false;
// 上次写了记录却没能发布时，再运行一次就会补上
let publish = false;
const split = { secret: process.env[SECRET_VARIABLE], onStep: showStep };
const options = { db, root, split, pretendMissing: values.fail, onMember: show, onWrite: () => { written = publish = true; } };
const release = () => importLibrary(db, readLibrary(root));
/** 先发布，再拆解：不等模型，也能查到这些专利 */
async function splitFamilies(familyIds: string[]) {
  try {
    await release();
  } catch {
    // 发布不了就先不花钱拆解，结束时再发布一次并说明原因
    return;
  }
  publish = false;
  if (familyIds.length && !showSplit(await splitWaiting({ ...split, db, root, onWrite: options.onWrite }, familyIds))) process.exitCode = 1;
}
try {
  if (values.retry ? positionals.length || values.domain || values.slots : positionals.length !== 1) throw new UserError(USAGE);
  await migrateAll(db, { collection: true });
  if (values.retry) {
    const results = await retryMissing(options, true);
    if (!results.length) console.log('没有需要重试的');
    for (const r of results) {
      for (const n of r.notes) console.log(`提示  ${n}`);
      if (r.error) {
        console.error(`${r.familyId} 没有完成：${r.error}`);
        process.exitCode = 1;
      }
    }
    publish = true;
    await splitFamilies(results.filter((r) => !r.error).map((r) => r.familyId));
  } else {
    const slots = values.slots?.split(',').map((s) => s.trim()).filter(Boolean);
    const result = await fetchFamily(positionals[0]!, options, { ...(values.domain ? { domain: values.domain } : {}), ...(slots ? { slots } : {}) });
    const missing = result.crawl.members.filter((m) => m.outcome !== 'complete').length;
    console.log(`${result.familyId}：${result.crawl.members.length} 件，没取全 ${missing} 件`);
    for (const n of result.notes) console.log(`提示  ${n}`);
    if (result.state === 'needs_slots') console.log('这是新家族，还没有写入。请加上 --domain 再运行一次；一天内不会重新抓取');
    else if (result.state === 'done') {
      publish = true;
      await splitFamilies([result.familyId]);
    }
  }
  for (const u of await listUnplaced(db)) console.log(`待处理  ${u.request}  ${u.title}：整个家族都标不出部位，没有写入。请运行 pnpm patents:fetch ${u.request} --domain ${u.domainId} --slots <部位>`);
  for (const p of await listPending(db)) console.log(`待重试  ${p.publication}  已失败 ${p.failures} 次，${p.nextTryAt.toLocaleString('zh-CN', { hour12: false })} 之后自动重试（须开着 pnpm dev）：${p.reason}`);
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  if (publish) {
    try {
      await release();
      publish = false;
    } catch (e) {
      console.error(`记录已写入，但没有发布：${(e as Error).message}\n排除问题后运行 pnpm records:import`);
      process.exitCode = 1;
    }
  }
  if (written && !publish) console.log('已写入 records/ 并发布，刷新门户即可看到');
  await close();
}
