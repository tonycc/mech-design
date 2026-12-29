// 在页面上新增品类、部位和改名时填写的内容

import { z } from 'zod';

const name = (what: string) => z.string(`请填写${what}`).trim().normalize('NFC').min(1, `请填写${what}`).max(40, `${what}最多 40 个字`).regex(/^[^\p{Cc}|｜]*$/u, `${what}不能有换行或竖线`);
/** 留空的由程序生成 */
const id = (what: string, rule: RegExp, allowed: string) =>
  z.string(`${what}须是文字`).trim().max(40, `${what}最多 40 个字符`).refine((x) => !x || rule.test(x), `${what}以小写字母开头，只能用${allowed}`).transform((x) => x || undefined).optional();

export const SlotCreate = z.strictObject({ name: name('部位名称'), id: id('部位编号', /^[a-z][a-z0-9_]*$/, '小写字母、数字和下划线') });
export type SlotCreate = z.infer<typeof SlotCreate>;

/** 每个品类至少有一个部位，所以一起填写。编号用作目录名 */
export const DomainCreate = z.strictObject({
  name: name('品类名称'),
  id: id('品类编号', /^[a-z][a-z0-9_-]*$/, '小写字母、数字、下划线和连字符').refine((x) => x !== 'common', '编号 common 留给通用内容，请换一个'),
  slot: SlotCreate,
});
export type DomainCreate = z.infer<typeof DomainCreate>;

export const Rename = z.strictObject({ name: name('名称') });
export type Rename = z.infer<typeof Rename>;
