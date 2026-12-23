import { z } from 'zod';

/** ISO 3166-1 两位国家和地区代码。写错的代码（如英国写成 UK）查不到任何专利，所以必须在表内 */
const ISO_COUNTRIES = new Set(
  `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
   CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
   GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
   KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT
   MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
   SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
   UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/),
);

/** 地区局和国际申请的代码，不是国家：专利在各生效国分别有效 */
const REGIONAL_OFFICES = new Set(['EP', 'WO', 'EA', 'AP', 'OA', 'GC']);

/** 可以生产或销售的国家；欧洲须逐国填写 */
export const Jurisdiction = z.string().superRefine((c, ctx) => {
  if (REGIONAL_OFFICES.has(c)) ctx.addIssue({ code: 'custom', message: `${c} 是地区局代码，不是国家，须写具体国家` });
  else if (!ISO_COUNTRIES.has(c)) ctx.addIssue({ code: 'custom', message: `${c} 不是有效的两位国家代码` });
});

/** 受理专利的国家或地区局 */
export const PatentOffice = z
  .string()
  .refine((c) => ISO_COUNTRIES.has(c) || REGIONAL_OFFICES.has(c), { error: (i) => `${String(i.input)} 不是有效的国家或地区局代码` });
