// 页面也要用，所以不引入校验库和 node 的模块

/** 核对人和日期齐全才算经人核对；只有其中一项的，仍是“未经人工核对” */
export const isReviewed = (x: { reviewedBy: string | null; reviewedOn: string | null }) => Boolean(x.reviewedBy && x.reviewedOn);

/** 会参与程序判定，须由研发负责人审定。平台负责人核对过引文不等于审定，所以不能标为已核对 */
const NEEDS_APPROVAL = ['baseline', 'failure_mode', 'structure'];
export const requiresApproval = (kind: string) => NEEDS_APPROVAL.includes(kind);

/** 处理方式：标为已核对、退回重拆、重新拆解、重新抓取、确认权利要求类型、选定部位、修改、不收录 */
export const REVIEW_ACTIONS = ['reviewed', 'returned', 'resplit', 'refetch', 'kinds', 'slots', 'edited', 'dropped'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
