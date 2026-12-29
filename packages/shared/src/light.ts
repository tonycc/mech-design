import type { PARSE_STATES, SOURCE_STATUSES, STATUS_LIGHTS } from './patent.ts';

export type StatusLight = (typeof STATUS_LIGHTS)[number];
export const LIGHT_ORDER: Record<StatusLight, number> = { RED: 0, YELLOW: 1, WHITE: 2 };

const SOURCE_REASON: Record<(typeof SOURCE_STATUSES)[number], string> = {
  GRANTED_ACTIVE: '已授权有效',
  PENDING: '审查中',
  INACTIVE_REPORTED: '疑似失效，未查册',
  UNKNOWN: '状态不明',
  PARSE_FAILED: '解析失败',
};

export const sourceReason = (status: (typeof SOURCE_STATUSES)[number]): string => SOURCE_REASON[status];

/** 客户查册叠加后的固定原因；不写客户的备注，第三方工具可以原样返回 */
export const CUSTOMER_REASONS = ['客户查册失效', '客户查册有效', '客户查册存疑', '查册结论不一致', '客户查册后有新的公开文本，须重新核对'] as const;

/** 客户查得失效，但登记后专利又有新的公开文本（例如后来授权了） */
export const CHECK_OUTDATED = { light: 'YELLOW', reason: '客户查册后有新的公开文本，须重新核对' } as const;

/** 知识库与客户，或客户自己的几条查册结论不一致 */
export const CHECKS_DISAGREE = { light: 'YELLOW', reason: '查册结论不一致', conflict: true } as const;

type Patent = { parseState: (typeof PARSE_STATES)[number] };
type Right = { publicSourceStatus: (typeof SOURCE_STATUSES)[number]; officialRegisterVerified: boolean; statusLight: StatusLight };

/**
 * 显示用的灯号和原因。没有技术特征可比的一律黄灯，即使记录里是红灯；白灯只来自人工查册，不改动。
 * customer 是客户自行查册的结论：与知识库的查册结论不一致时显示黄灯并标出 conflict；
 * 知识库查过册的黄灯表示有效，但库里没有授权文本，与客户的“有效”不算不一致。
 * 知识库没有查册时以客户为准，但客户查得有效也只在已授权、已拆解技术特征时才显示红灯。
 */
export function explainLight(patent: Patent, right: Right, customer?: { statusLight: StatusLight } | null): { light: StatusLight; reason: string; conflict?: true } {
  const product = productLight(patent, right);
  if (!customer) return product;
  if (right.officialRegisterVerified) {
    const agrees = customer.statusLight === right.statusLight || (right.statusLight === 'YELLOW' && customer.statusLight === 'RED');
    if (!agrees) return CHECKS_DISAGREE;
    return product;
  }
  if (customer.statusLight === 'WHITE') return { light: 'WHITE', reason: '客户查册失效' };
  if (customer.statusLight === 'YELLOW') return { light: 'YELLOW', reason: '客户查册存疑' };
  if (right.publicSourceStatus === 'GRANTED_ACTIVE' && patent.parseState === 'elements_done') return { light: 'RED', reason: '客户查册有效' };
  return product;
}

function productLight(patent: Patent, right: Right): { light: StatusLight; reason: string } {
  if (right.statusLight === 'WHITE') return { light: 'WHITE', reason: '已查册失效' };
  if (patent.parseState === 'not_fetched') return { light: 'YELLOW', reason: '未取到原文' };
  if (patent.parseState === 'failed') return { light: 'YELLOW', reason: '解析失败' };
  const status = right.publicSourceStatus;
  // 查过册的以登记簿为准，不看公开源的状态
  const verified = right.officialRegisterVerified;
  const granted = right.statusLight === 'RED';
  const reason = !verified ? SOURCE_REASON[status] : granted ? '已查册有效' : '已查册有效，未见授权文本';
  // 同一件在各国状态可能不同，原因须写该国的状态
  if (patent.parseState === 'not_split') return { light: 'YELLOW', reason: `${granted ? '已授权' : reason}，未拆解` };
  return { light: right.statusLight, reason };
}
