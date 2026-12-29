// 以前标为已核对或审定过的记录。现在不再新增，只用来验证旧数据仍受保护
import { globSync } from 'node:fs';
import { knowledgeHash } from '@mech-design/wiki-compiler';
import type { Copy } from './library.ts';

/** 给一条设计知识写上核对人、日期和现在内容的校验值，并存进数据库 */
export async function signKnowledge(copy: Copy, id: string, { by, on }: { by: string; on: string }): Promise<void> {
  const library = copy.library();
  const reviewed_hash = knowledgeHash(library, library.knowledge.find((k) => k.record.record_id === id)!.record);
  for (const file of globSync('domains/*/records/knowledge/*.yaml', { cwd: copy.files })) {
    copy.edit(file, (d) => { for (const r of d.knowledge ?? []) if (r.record_id === id) Object.assign(r, { reviewed_by: by, reviewed_on: on, reviewed_hash }); });
  }
  await copy.save();
}
