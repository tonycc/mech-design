import type { GRANT_STATES, PARSE_STATES, SOURCE_STATUSES, STATUS_LIGHTS } from './patent.ts';

export type StatusLight = (typeof STATUS_LIGHTS)[number];
export const LIGHT_ORDER: Record<StatusLight, number> = { RED: 0, YELLOW: 1, WHITE: 2 };

const SOURCE_REASON: Record<(typeof SOURCE_STATUSES)[number], string> = {
  GRANTED_ACTIVE: '已授权有效',
  PENDING: '审查中',
  INACTIVE_REPORTED: '疑似失效，未查册',
  UNKNOWN: '状态不明',
  PARSE_FAILED: '解析失败',
};
const GRANT_REASON: Record<(typeof GRANT_STATES)[number], string> = { granted: '已授权', published_only: '审查中', unknown: '状态不明' };

/** 显示用的灯号和原因。没有要件可比的一律黄灯，即使记录里是红灯；白灯只来自人工查册，不改动 */
export function explainLight(
  patent: { parseState: (typeof PARSE_STATES)[number]; grantState: (typeof GRANT_STATES)[number] },
  right: { publicSourceStatus: (typeof SOURCE_STATUSES)[number]; officialRegisterVerified: boolean; statusLight: StatusLight },
): { light: StatusLight; reason: string } {
  if (right.statusLight === 'WHITE') return { light: 'WHITE', reason: '已查册失效' };
  if (patent.parseState === 'failed') return { light: 'YELLOW', reason: '解析失败' };
  if (patent.parseState === 'not_split') return { light: 'YELLOW', reason: `${GRANT_REASON[patent.grantState]}，未拆解` };
  if (right.officialRegisterVerified) {
    if (right.publicSourceStatus === 'GRANTED_ACTIVE') return { light: right.statusLight, reason: '已查册有效' };
    if (right.publicSourceStatus === 'INACTIVE_REPORTED') return { light: right.statusLight, reason: '疑似失效' };
  }
  return { light: right.statusLight, reason: SOURCE_REASON[right.publicSourceStatus] };
}
