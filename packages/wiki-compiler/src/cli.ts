// records:check、records:import、records:export：文件与知识库之间的检查、导入和导出
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { connect, migrateAll, UserError } from '@mech-design/server';
import { checkLibrary } from './check.ts';
import { loadGood } from './commit-records.ts';
import { type Library, readLibrary } from './library.ts';
import { isOpened, openLibrary } from './open-library.ts';
import type { StoredRecord } from './records.ts';
import { importFiles, samplesIn, writeExport } from './transfer-files.ts';

const USAGE = `用法：
  pnpm records:check [目录]                检查文件是否合格，不需要数据库
  pnpm records:import [目录] [--overwrite]  把文件导入数据库，只增改，不删除；两边都改过的列出来，加 --overwrite 才以文件为准
  pnpm records:export <空目录>             把数据库里的全部记录导出成文件
  不写目录时用 private/samples`;
const root = process.cwd();
const { values, positionals: [command, given, ...rest] } = parseArgs({ allowPositionals: true, options: { overwrite: { type: 'boolean', default: false } } });
const summary = (library: Library) => {
  const patents = library.families.reduce((n, f) => n + f.patents.length, 0);
  const structures = library.knowledge.filter((k) => k.record.kind === 'structure').length;
  return `${library.families.length} 个家族、${patents} 件专利、${library.knowledge.length - structures} 条设计知识、${structures} 种结构`;
};

/** 写错目录时读到 0 条，不能算检查通过或已导入 */
function readGiven(from: string): Library {
  if (!existsSync(from)) throw new UserError(`找不到 ${from}。${given ? '' : '真实样板不在仓库里；请放到这里，或写明目录'}`);
  const library = readLibrary(from);
  if (!library.records.size && !library.issues.length) throw new UserError(`${from} 里没有记录文件`);
  return library;
}
function check(from: string) {
  const library = readGiven(from);
  const issues = checkLibrary(library);
  for (const i of issues) console.log(`${i.level === 'error' ? '错误' : '提示'}  ${i.where}  ${i.message}`);
  const errors = issues.filter((i) => i.level === 'error').length;
  console.log(`${summary(library)}；错误 ${errors}，提示 ${issues.length - errors}`);
  if (errors) process.exitCode = 1;
}

async function withDatabase(run: (place: { db: ReturnType<typeof connect>['db']; root: string }) => Promise<void>) {
  const { db, close } = connect();
  try {
    await migrateAll(db, { collection: true });
    await run({ db, root });
  } finally {
    await close();
  }
}
const names = (list: StoredRecord[]) => list.map((r) => `  ${r.kind} ${r.id}`).join('\n');

try {
  if (rest.length || (values.overwrite && command !== 'import')) throw new UserError(USAGE);
  const from = given ? resolve(given) : samplesIn(root);
  if (command === 'check') check(from);
  else if (command === 'import') {
    readGiven(from);
    await withDatabase(async (place) => {
      if (!(await isOpened(place.db))) {
        await openLibrary(place, from);
        console.log(`已导入：${summary(await loadGood(place))}`);
        return;
      }
      const { added, updated, conflicts, newer, missing, imported } = await importFiles(place, from, values);
      if (imported) console.log(`已导入：新增 ${added.length} 条，更新 ${updated.length + conflicts.length} 条`);
      else {
        console.error(`没有导入：这 ${conflicts.length} 条在文件和数据库里都改过，不知道以哪个为准\n${names(conflicts)}\n确定以文件为准的，加 --overwrite 再运行；要留数据库里的，先从文件里去掉`);
        process.exitCode = 1;
      }
      if (newer) console.log(`${newer} 条在数据库里改过，文件没有变，保留数据库里的`);
      if (missing) console.log(`${missing} 条只在数据库里有，没有删除`);
    });
  } else if (command === 'export' && given) {
    await withDatabase(async (place) => {
      const library = await loadGood(place);
      console.log(`已导出到 ${from}：${summary(library)}，共 ${writeExport(library, from)} 个文件。原件不在里面`);
    });
  } else throw new UserError(USAGE);
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
