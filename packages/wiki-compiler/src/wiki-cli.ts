import { parseArgs } from 'node:util';
import { connect, migrateAll, UserError } from '@mech-design/server';
import { rebuildPages } from './commit-records.ts';
import { readGood } from './family-records.ts';
import { stalePages } from './weaver-linter.ts';

const { values } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
const root = process.cwd();

try {
  if (values.check) {
    const stale = stalePages(readGood(root));
    for (const p of stale) console.log(`${p.where}  ${p.stale}`);
    console.log(stale.length ? `${stale.length} 个页面已过期` : '页面都是最新的');
    if (stale.length) process.exitCode = 1;
  } else {
    const { db, close } = connect();
    try {
      await migrateAll(db, { collection: true });
      const { pages } = await rebuildPages({ db, root });
      console.log(pages ? `已重新生成 ${pages} 个页面并发布` : '页面都是最新的');
    } finally {
      await close();
    }
  }
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
