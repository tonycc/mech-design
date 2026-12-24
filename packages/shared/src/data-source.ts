import { z } from 'zod';

export const SOURCE_STATES = ['enabled', 'disabled'] as const;

/** 可以修改的抓取设置 */
export const DataSourceSettings = z.strictObject({
  /** 每件间隔，单位秒 */
  intervalSeconds: z.int('间隔须为整数').min(1, '间隔至少 1 秒').max(86_400, '间隔最多 86400 秒'),
  retries: z.int('重试次数须为整数').min(0, '重试次数为 0 到 10').max(10, '重试次数为 0 到 10'),
  state: z.enum(SOURCE_STATES, '没有选择状态'),
});
export type DataSourceSettings = z.infer<typeof DataSourceSettings>;

/** 修改时带上打开弹窗时的版本，已被别处改过的不覆盖 */
export const DataSourceUpdate = z.strictObject({ revision: z.int('版本不正确').min(1, '版本不正确').max(2_147_483_647, '版本不正确'), settings: DataSourceSettings });
export type DataSourceUpdate = z.infer<typeof DataSourceUpdate>;
