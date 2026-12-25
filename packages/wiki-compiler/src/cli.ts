import { connect, UserError } from '@mech-design/server';
import { checkLibrary } from './check.ts';
import { importRecords } from './commit-records.ts';
import { type Issue, type Library, readLibrary } from './library.ts';

const command = process.argv[2];
if (command !== 'check' && command !== 'import') throw new Error('用法：cli.ts check | import');

function report(library: Library, issues: Issue[]) {
  for (const i of issues) console.log(`${i.level === 'error' ? '错误' : '提示'}  ${i.where}  ${i.message}`);
  const errors = issues.filter((i) => i.level === 'error').length;
  const patents = library.families.reduce((n, f) => n + f.patents.length, 0);
  const structures = library.knowledge.filter((k) => k.record.kind === 'structure').length;
  console.log(`${library.families.length} 个家族、${patents} 件专利、${library.knowledge.length - structures} 条设计知识、${structures} 种结构；错误 ${errors}，提示 ${issues.length - errors}`);
  if (errors) process.exitCode = 1;
}

if (command === 'check') {
  const library = readLibrary(process.cwd());
  report(library, checkLibrary(library));
} else {
  const { db, close } = connect();
  try {
    const { library, issues, result } = await importRecords({ db, root: process.cwd() });
    report(library, issues);
    if (result) {
      const line = (n: typeof result.written) => `专利 ${n.patents}、法律状态 ${n.rights}、权利要求 ${n.claims}、采集记录 ${n.coverage}、设计知识 ${n.knowledge}、用语表 ${n.vocabularies}`;
      console.log(`已导入：${line(result.written)}`);
      console.log(`已从库中删除：${line(result.deleted)}`);
    }
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    console.error(`没有导入：${e.message}`);
    process.exitCode = 1;
  } finally {
    await close();
  }
}
