import { z } from 'zod';

/** 允许使用的单位；1 表示无量纲 */
export const UNITS = [
  '1', '%', 'mm', 'um', 'm', 'deg', 'arcmin', 'mm2', 'mm3', 'g', 'kg', 'g/cm3', 'N', 'kN', 'N/mm', 'N·mm', 'N·m', 'MPa', 'GPa',
  'rpm', 'Hz', 'm/s', 'mm/s', 'm/s2', 'dB', 's', 'min', 'h', 'degC', '1/K', 'W', 'CNY',
] as const;
export const Unit = z.enum(UNITS, { error: (i) => `单位 ${JSON.stringify(i.input)} 不在允许的单位表内` });
