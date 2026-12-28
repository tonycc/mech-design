import { z } from 'zod';

/**
 * 硬度标度，照原文写，互相不换算。HRA 用于硬质合金和薄硬化层，HRB 用于软钢和铜合金。
 * HB 是旧资料的写法，没有写明用的是钢球还是硬质合金球，所以单列，不当作 HBW
 */
export const HARDNESS_SCALES = ['HRC', 'HRA', 'HRB', 'HV', 'HBW', 'HB'] as const;
/** 允许使用的单位；1 表示无量纲 */
export const UNITS = [
  '1', '%', 'mm', 'um', 'm', 'deg', 'arcmin', 'mm2', 'mm3', 'g', 'kg', 'g/cm3', 'N', 'kN', 'N/mm', 'N·mm', 'N·m', 'MPa', 'GPa',
  'rpm', 'Hz', 'm/s', 'mm/s', 'm/s2', 'dB', 's', 'min', 'h', 'degC', '1/K', 'W', 'CNY', ...HARDNESS_SCALES,
] as const;
export const Unit = z.enum(UNITS, { error: (i) => `单位 ${JSON.stringify(i.input)} 不在允许的单位表内` });
