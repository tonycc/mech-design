// 启动门户时备好知识库。第一次启动时从文件导入一次，以后以数据库为准
import { UserError } from '@mech-design/server';
import { openLibrary, type Place } from '@mech-design/wiki-compiler';

/** 有问题时说明原因。返回能不能打开门户 */
export async function openAtStart(place: Place, from?: string): Promise<boolean> {
  try {
    const imported = await openLibrary(place, from);
    if (imported?.changed) console.log(`第一次启动，已从文件导入：专利 ${imported.written.patents} 件、设计知识与结构 ${imported.written.knowledge} 条。以后以数据库为准，不再导入`);
    return true;
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    console.error(`门户没有启动：${e.message}`);
    return false;
  }
}
