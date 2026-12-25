// 由记录生成的 Wiki 页面。供人和智能体阅读，专利比对和放行不读这里

import { type WikiKind, wikiSlug } from '@mech-design/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from './client.ts';
import { wikiPages } from './schema.ts';

/** 已过期的页面，最近一次导入或发布时查出 */
export const listStalePages = (db: Pick<Db, 'select'>) => db.select({ slug: wikiPages.slug, title: wikiPages.title }).from(wikiPages).where(eq(wikiPages.stale, true)).orderBy(asc(wikiPages.slug));

/** 一个页面的正文、所引记录和是否过期，没有这一页时返回 null。id 是部位或家族的编号，各国法律状态填品类编号；过期的由调用方注明 */
export async function getWikiPage(db: Pick<Db, 'select'>, { domain, kind, id }: { domain: string; kind: WikiKind; id: string }) {
  const [page] = await db.select().from(wikiPages).where(eq(wikiPages.slug, wikiSlug(kind, domain, id)));
  return page ?? null;
}
