// 启动门户时把 records/ 导入数据库
import { type Db, schema, UserError } from '@mech-design/server';
import { importRecords } from '@mech-design/wiki-compiler';

/** 有问题时不导入，说明原因；库里有上次的内容就继续用。返回能不能打开门户 */
export async function importAtStart(db: Db, root: string): Promise<boolean> {
  let problems: string[] = [];
  try {
    const { issues, result } = await importRecords({ db, root });
    problems = issues.filter((i) => i.level === 'error').map((e) => `${e.where}  ${e.message}`);
    if (result) console.log(`已导入：专利 ${result.written.patents} 件、设计知识与结构 ${result.written.knowledge} 条`);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    problems = [e.message];
  }
  if (!problems.length) return true;
  console.error('没有导入：');
  for (const p of problems) console.error(`  ${p}`);
  const kept = await db.select({ name: schema.domainVocabularies.name }).from(schema.domainVocabularies);
  // 旧版本导入的内容没有中文名，新版页面打不开
  if (!kept.length || kept.some((v) => !v.name)) {
    console.error(kept.length ? '库里是旧版本导入的内容，新版门户打不开。请先处理以上问题再启动。' : '库里还没有内容，请先处理以上问题再启动。');
    return false;
  }
  console.error('门户继续显示上次导入的内容。');
  return true;
}
