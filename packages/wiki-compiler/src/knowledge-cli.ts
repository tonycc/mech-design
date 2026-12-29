import { connect, migrateAll, requestExtraction, UserError } from '@mech-design/server';
import { familiesOf } from './jobs.ts';
import { loadLibrary } from './commit-records.ts';

const names = process.argv.slice(2).filter((x) => x !== '--');
const { db, close } = connect();
try {
  if (!names.length || names.some((x) => x.startsWith('-'))) throw new UserError('用法：pnpm patents:knowledge <公开号或家族编号…>  给以前入库的专利提炼设计知识，由运行中的门户处理；之后来源变了会自动重新提炼');
  await migrateAll(db, { collection: true });
  const library = await loadLibrary({ db, root: process.cwd() });
  const unknown = names.filter((x) => !familiesOf(library, [x]).length);
  if (unknown.length) throw new UserError(`库里没有 ${unknown.join('、')}`);
  for (const familyId of familiesOf(library, names)) console.log((await requestExtraction(db, familyId)) ? `${familyId} 已排队，请在门户的“专利抓取”页查看` : `${familyId} 正在提炼`);
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await close();
}
