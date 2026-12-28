// 由记录生成的 Wiki 页面。供人和智能体阅读，专利比对和放行不读这里

import { type WikiKind, wikiSlug } from '@mech-design/shared';
import { eq } from 'drizzle-orm';
import type { Db } from './client.ts';
import { wikiPages } from './schema.ts';

/** 一个页面的正文和所引记录，没有这一页时返回 null。id 是部位或家族的编号，各国法律状态填品类编号 */
export async function getWikiPage(db: Pick<Db, 'select'>, { domain, kind, id }: { domain: string; kind: WikiKind; id: string }) {
  const [page] = await db.select().from(wikiPages).where(eq(wikiPages.slug, wikiSlug(kind, domain, id)));
  return page ?? null;
}
