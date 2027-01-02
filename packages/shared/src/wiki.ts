/** 由记录生成的三种页面：各国法律状态、结构方案（形态学选型表）、专利家族（来源阅读页） */
export const WIKI_KINDS = ['status', 'structure', 'source'] as const;
export type WikiKind = (typeof WIKI_KINDS)[number];

/** 页面在库里的编号，与门户的地址对应。各国法律状态只有一页，不用写编号 */
export const wikiSlug = (kind: WikiKind, id = ''): string => (kind === 'status' ? kind : `${kind}/${id}`);
