import { z } from 'zod';

export const MODEL_APIS = ['openai', 'anthropic', 'gemini'] as const;
export type ModelApi = (typeof MODEL_APIS)[number];
export const MODEL_API_NAME: Record<ModelApi, string> = { openai: 'OpenAI 兼容', anthropic: 'Anthropic', gemini: 'Gemini' };

/** 由大模型完成的步骤，分别选择模型 */
export const MODEL_STEP_NAME = {
  split: '拆解技术特征',
  review: '复核译述',
  summary: '写摘要',
  summary_review: '复核摘要',
  part_merge: '归并零件名称',
  part_review: '复核零件名称',
  knowledge: '提炼设计知识',
  knowledge_review: '复核设计知识',
  scan: '识别扫描件',
  conclusions: '拆成单条结论',
  terms: '对应标准用语',
} as const;
export type ModelStep = keyof typeof MODEL_STEP_NAME;
export const MODEL_STEPS = Object.keys(MODEL_STEP_NAME) as [ModelStep, ...ModelStep[]];
export const ModelStep = z.enum(MODEL_STEPS, '没有这个步骤');

/** 复核的步骤 → 它复核的步骤；用同一个模型时须标注“同模型复核” */
export const REVIEW_OF: Partial<Record<ModelStep, ModelStep[]>> = { review: ['split'], part_review: ['part_merge'], summary_review: ['summary'], knowledge_review: ['knowledge', 'conclusions'] };
/** 同一个模型配了两次也算同一个 */
export const isSameModel = (a: { model: string }, b: { model: string }) => a.model.toLowerCase() === b.model.toLowerCase();

const line = (what: string, max: number) => z.string(`没有填写${what}`).trim().min(1, `没有填写${what}`).max(max, `${what}最多 ${max} 个字`).regex(/^\P{Cc}*$/u, `${what}不能换行`);

/** 地址会显示在页面上，不能夹带密钥 */
const Url = line('地址', 500).superRefine((value, ctx) => {
  const wrong = (message: string) => ctx.addIssue({ code: 'custom', message });
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol)) return wrong('地址须以 http:// 或 https:// 开头');
  if (url.username || url.password || /[?#]/.test(value)) return wrong('地址不能带用户名、密码、? 或 #，密钥请填在“密钥”里');
  if (/\/(?:chat\/completions|messages)\/*$|:generateContent$/.test(value)) wrong('地址不用写到具体的调用路径，请去掉最后一段');
}).transform((value) => value.replace(/\/+$/, ''));

const place = { api: z.enum(MODEL_APIS, '没有选择接口'), url: Url };
const Model = line('模型', 200);
export const isModelId = (value: string) => Model.safeParse(value).data === value;
export const ModelSettings = z.strictObject({ name: line('名称', 60), ...place, model: Model });
export type ModelSettings = z.infer<typeof ModelSettings>;

/** 只收可见的英文字符：带换行或中文的发不出去，报错时还会露出原文 */
export const ModelKey = z.string('密钥不正确').trim().min(1, '没有填写密钥').max(4000, '密钥太长').regex(/^[\x21-\x7e]+$/, '密钥只能是英文字母、数字和符号，中间不能有空格');

const int = (what: string) => z.int(`${what}不正确`).min(1, `${what}不正确`).max(2_147_483_647, `${what}不正确`);
const revision = int('版本');
/** 内部部署的可以没有密钥 */
export const ModelCreate = z.strictObject({ settings: ModelSettings, key: ModelKey.optional() });
export type ModelCreate = z.infer<typeof ModelCreate>;
/** 还没保存时，用所填的地址和密钥取模型列表。修改时写 id，不填密钥就用已保存的 */
export const ModelSource = z.strictObject({ ...place, key: ModelKey.optional(), id: int('编号').optional() });
export type ModelSource = z.infer<typeof ModelSource>;
/** 保存前测试 */
export const ModelTrial = ModelSource.extend({ model: Model });
export type ModelTrial = z.infer<typeof ModelTrial>;
/** 不填密钥表示沿用原来的 */
export const ModelUpdate = ModelCreate.extend({ revision });
export type ModelUpdate = z.infer<typeof ModelUpdate>;
export const ModelRevision = z.strictObject({ revision });
export const StepModel = z.strictObject({ modelId: int('编号').nullable() });
