import { z } from 'zod';
import { ISO_COUNTRIES } from './country-codes.ts';

const ISO = new Set(ISO_COUNTRIES);

/** 地区局和国际申请的代码，不是国家：专利在各生效国分别有效 */
const REGIONAL_OFFICES = new Set(['EP', 'WO', 'EA', 'AP', 'OA', 'GC']);

/** 可以生产或销售的国家；欧洲须逐国填写 */
export const Jurisdiction = z.string().superRefine((c, ctx) => {
  if (REGIONAL_OFFICES.has(c)) ctx.addIssue({ code: 'custom', message: `${c} 是地区局代码，不是国家，须写具体国家` });
  else if (!ISO.has(c)) ctx.addIssue({ code: 'custom', message: `${c} 不是有效的两位国家代码` });
});

/** 受理专利的国家或地区局 */
export const PatentOffice = z
  .string()
  .refine((c) => ISO.has(c) || REGIONAL_OFFICES.has(c), { error: (i) => `${String(i.input)} 不是有效的国家或地区局代码` });
