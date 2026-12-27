import { z } from 'zod';
import { STATUS_LIGHTS } from './patent.ts';

const filled = (what: string) => z.string(`请填写${what}`).trim().min(1, `请填写${what}`).max(200, `${what}最多 200 个字`);

/** 客户自行查册的结论，按“专利 × 国家”一条；保存后立即生效，不写进 records/ */
export const CustomerCheckInput = z.strictObject({
  statusLight: z.enum(STATUS_LIGHTS, '请选择查册结论'),
  registerName: filled('登记簿'),
  queryRef: filled('查询编号'),
  checkedBy: filled('查册人'),
  checkedOn: z.iso.date('查册日期须为 YYYY-MM-DD'),
  note: z.string('备注须为文字').trim().max(1000, '备注最多 1000 个字').nullish().transform((s) => s || null),
});
export type CustomerCheckInput = z.infer<typeof CustomerCheckInput>;

/** 页面上看到的内容，服务端据此判断有没有变过 */
const seen = {
  /** 这件专利的全部公开号 */
  publications: z.array(z.string(), '缺少专利的公开号，请刷新页面'),
};
const updatedAt = z.string('缺少查册的更新时间，请刷新页面').min(1, '缺少查册的更新时间，请刷新页面');
export const CustomerCheckCreate = CustomerCheckInput.extend(seen);
export type CustomerCheckCreate = z.infer<typeof CustomerCheckCreate>;
export const CustomerCheckUpdate = CustomerCheckInput.extend({ ...seen, updatedAt });
export type CustomerCheckUpdate = z.infer<typeof CustomerCheckUpdate>;
export const CustomerCheckRevoke = z.strictObject({ updatedAt });
