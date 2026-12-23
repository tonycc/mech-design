import { connect } from '@mech-design/server';
import { checkLibrary } from './check.ts';
import { readLibrary } from './library.ts';
import { importLibrary } from './sync-index.ts';

const command = process.argv[2];
if (command !== 'check' && command !== 'import') throw new Error('用法：cli.ts check | import');

const library = readLibrary(process.cwd());
const issues = checkLibrary(library);
for (const i of issues) console.log(`${i.level === 'error' ? '错误' : '提示'}  ${i.where}  ${i.message}`);
const errors = issues.filter((i) => i.level === 'error').length;
const patents = library.families.reduce((n, f) => n + f.patents.length, 0);
const structures = library.knowledge.filter((k) => k.record.kind === 'structure').length;
console.log(`${library.families.length} 个家族、${patents} 件专利、${library.knowledge.length - structures} 条设计知识、${structures} 种结构；错误 ${errors}，提示 ${issues.length - errors}`);

if (errors) process.exitCode = 1;
else if (command === 'import') {
  const { db, close } = connect();
  try {
    const { written, deleted } = await importLibrary(db, library);
    const line = (n: typeof written) => `专利 ${n.patents}、法律状态 ${n.rights}、权利要求 ${n.claims}、采集记录 ${n.coverage}、设计知识 ${n.knowledge}、用语表 ${n.vocabularies}`;
    console.log(`已导入：${line(written)}`);
    console.log(`已从库中删除：${line(deleted)}`);
  } finally {
    await close();
  }
}
