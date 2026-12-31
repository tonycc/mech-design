import { z } from 'zod';

/**
 * 硬度标度，照原文写，互相不换算。HRA 用于硬质合金和薄硬化层，HRB 用于软钢和铜合金。
 * HB 是旧资料的写法，没有写明用的是钢球还是硬质合金球，所以单列，不当作 HBW
 */
export const HARDNESS_SCALES = ['HRC', 'HRA', 'HRB', 'HV', 'HBW', 'HB'] as const;
const SCALES = [...HARDNESS_SCALES].sort((a, b) => b.length - a.length).join('|');
const NAMED_SCALE = new RegExp(`\\s*(?:[(（]\\s*(?:${SCALES})\\s*[)）]|(?<![A-Za-z])(?:${SCALES}))$`);
/** 同一指标不能混用单位，硬度又不能换算，所以硬度的指标名称带上标度：表面硬度（HRC） */
export function metricName(metric: string, unit: string | null | undefined): string {
  if (!(HARDNESS_SCALES as readonly (string | null | undefined)[]).includes(unit)) return metric;
  const name = metric.trim().replace(NAMED_SCALE, '');
  // 写在名称中间的不重复加
  return new RegExp(`(?<![A-Za-z])${unit}(?![A-Za-z])`).test(name) ? name : `${name || '硬度'}（${unit}）`;
}
/** 允许使用的单位；1 表示无量纲。互相不换算；除 mph 外不收英制，单独用英制的由人处理 */
export const UNITS = [
  '1', '%', 'mm', 'um', 'cm', 'm', 'deg', 'arcmin', 'mm2', 'mm3', 'g', 'kg', 'g/cm3', 'N', 'kN', 'N/mm', 'N·mm', 'N·m', 'Pa', 'kPa', 'MPa', 'GPa',
  'rpm', 'Hz', 'kHz', 'm/s', 'mm/s', 'km/h', 'mph', 'm/s2', 'dB', 'ms', 's', 'min', 'h', 'degC', '1/K', 'W', 'kW', 'CNY', ...HARDNESS_SCALES,
] as const;
export const Unit = z.enum(UNITS, { error: (i) => `单位 ${JSON.stringify(i.input)} 不在允许的单位表内` });
