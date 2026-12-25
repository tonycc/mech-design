/** 由记录生成的三种页面：各国法律状态、部位（形态学选型表）、专利家族（来源阅读页） */
export const WIKI_KINDS = ['status', 'slot', 'source'] as const;
export type WikiKind = (typeof WIKI_KINDS)[number];

/** 页面在库里的编号，与门户的地址对应。家族编号全库唯一，不带品类：一个家族可以列在几个品类下 */
export const wikiSlug = (kind: WikiKind, domain: string, id: string): string => (kind === 'status' ? `status/${domain}` : kind === 'slot' ? `slot/${domain}/${id}` : `source/${id}`);
