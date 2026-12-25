// wiki/ 里的文件：放在哪里，头部怎么写。内容由 weaver-linter.ts 渲染

import { type WikiKind, wikiSlug } from '@mech-design/shared';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { COMMON, type Library } from './library.ts';

export interface PageRef {
  kind: WikiKind;
  packageId: string;
  /** 部位或家族的编号；各国法律状态每个品类一页，用品类编号 */
  id: string;
  title: string;
  where: string;
}
export const slugOf = ({ kind, packageId, id }: Pick<PageRef, 'kind' | 'packageId' | 'id'>) => wikiSlug(kind, packageId, id);
const wikiOf = (packageId: string) => `${packageId === COMMON ? COMMON : `domains/${packageId}`}/wiki`;

/** 有的文件系统不分大小写和字符的组合方式，这样算相同的是同一个文件 */
export const foldName = (s: string) => s.normalize('NFC').toLowerCase();

/** 部位页用中文名作文件名；名称不能作文件名，或不分大小写时与别的部位相同的，改用编号 */
function slotFiles(slots: { id: string; name: string }[]): Map<string, string> {
  const taken = slots.flatMap((s) => [...new Set([foldName(s.id), foldName(s.name)])]);
  const usable = (name: string) => /^[\p{L}\p{N}][\p{L}\p{N} _（）()·-]{0,59}$/u.test(name) && name === name.trim() && taken.filter((t) => t === foldName(name)).length === 1;
  return new Map(slots.map(({ id, name }) => [id, usable(name.normalize('NFC')) ? name.normalize('NFC') : id]));
}

/** 按现在的记录应该有哪些页面。每个品类一页各国法律状态，每个部位一页，每个家族一页 */
export function expectedPages(library: Pick<Library, 'vocabularies' | 'families'>): PageRef[] {
  const pages: PageRef[] = [];
  for (const [packageId, { componentSlots }] of library.vocabularies) {
    if (!componentSlots.length) continue;
    pages.push({ kind: 'status', packageId, id: packageId, title: '各国法律状态', where: `${wikiOf(packageId)}/legal_status.md` });
    const files = slotFiles(componentSlots);
    for (const { id, name } of componentSlots) pages.push({ kind: 'slot', packageId, id, title: name, where: `${wikiOf(packageId)}/components/${files.get(id)!}.md` });
  }
  for (const { packageId, record } of library.families) pages.push({ kind: 'source', packageId, id: record.family_id, title: record.title, where: `${wikiOf(packageId)}/sources/${record.family_id}.md` });
  return pages;
}

const NOTICE = '# 由程序按 records/ 生成，不要手改；改了记录后，在“发布更新”页点“重新生成”，或运行 pnpm wiki:build';
const Header = z.object({ page: z.enum(['各国法律状态', '形态学选型表', '来源阅读']), id: z.string(), title: z.string(), records: z.record(z.string(), z.string()) });
export type Header = z.infer<typeof Header>;
export const PAGE_NAME: Record<WikiKind, Header['page']> = { status: '各国法律状态', slot: '形态学选型表', source: '来源阅读' };

export const withHeader = (header: Header, body: string): string => `---\n${NOTICE}\n${stringify(header, { lineWidth: 0 })}---\n\n${body}`;
/** 不是程序生成的，或头部被改坏的，返回 undefined */
export function readHeader(content: string): Header | undefined {
  const [, source] = /^---\n([^]*?)\n---\n/.exec(content) ?? [];
  if (!source?.startsWith(NOTICE)) return undefined;
  try {
    return Header.safeParse(parse(source)).data;
  } catch {
    return undefined;
  }
}
