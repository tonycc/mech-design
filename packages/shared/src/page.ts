import { z } from 'zod';

/** 列表每页多少条 */
export const PAGE_SIZE = 20;
/** 页码写在地址里，可能被改坏：不是正整数的当作第一页，超出的退到最后一页 */
export const pageOf = (total: number, wanted: unknown, size = PAGE_SIZE) =>
  Math.min(Math.max(1, Math.ceil(total / size)), Math.max(1, Math.trunc(Number(wanted)) || 1));
export const PageQuery = z.object({ page: z.string().optional() });
