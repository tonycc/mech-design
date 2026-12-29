// 第三方工具接入：页面和服务端共用

import { z } from 'zod';

/** 开放给第三方工具的。前几个是只读的查询；report_error 只能新增报错，不能改知识 */
export const MCP_TOOLS = {
  fetch_jurisdiction_fto_set: '按部位和国家取全部专利',
  query_domain_evidences: '查设计知识',
  get_source_evidence_detail: '按编号读原文',
  navigate_domain_wiki: '读目录和知识页面',
  report_error: '报告一条内容的错误，提交前由提问的人确认',
} as const;
export type McpToolName = keyof typeof MCP_TOOLS;
export const MCP_TOOL_NAMES = Object.keys(MCP_TOOLS) as McpToolName[];
export type McpQueryName = Exclude<McpToolName, 'report_error'>;
/** 能在页面上试查的 */
export const MCP_QUERY_NAMES = MCP_TOOL_NAMES.filter((n): n is McpQueryName => n !== 'report_error');

/** ok 有结果，failed 出错，refused 工具没有开放或参数不合规定 */
export const MCP_OUTCOMES = ['ok', 'failed', 'refused'] as const;
export type McpOutcome = (typeof MCP_OUTCOMES)[number];
export const MCP_OUTCOME_NAME: Record<McpOutcome, string> = { ok: '成功', failed: '出错', refused: '已拒绝' };

export const McpTokenCreate = z.strictObject({ name: z.string('请填写名称').trim().min(1, '请填写名称').max(50, '名称最多 50 个字') });
export type McpTokenCreate = z.infer<typeof McpTokenCreate>;
