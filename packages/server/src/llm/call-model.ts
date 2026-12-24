// 用同一种写法调用三种接口。密钥只放在请求头里，出错时的说明不带出密钥

import type { ModelApi } from '@mech-design/shared';
import { UserError } from '../db/client.ts';

export interface ModelTarget { api: ModelApi; url: string; model: string; key: string | null }
export interface ModelRequest { system?: string; prompt: string }
export interface CallOptions { fetch?: typeof fetch; timeout?: number }

/** 接通了，但这一次的回答不能用；换个问法或再问一次可能就好，与地址、密钥和网络无关 */
export class ModelAnswerError extends UserError {}
/** 没有调用成功。rejected 表示对方不接受这一次的内容，换一件可能就好；其余多半每件都会这样 */
export class ModelCallError extends UserError {
  readonly rejected: boolean;
  constructor(message: string, rejected = false) {
    super(message);
    this.rejected = rejected;
  }
}

/** 不能超过 5 分钟：Node 自带的 fetch 等回应最多这么久 */
const TIMEOUT = 240_000;
/** Anthropic 必须写明上限，思考也算在内。其余接口用模型自己的上限 */
const MAX_TOKENS = 16_000;

type Json = Record<string, unknown>;
const object = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(object) : []);
const string = (v: unknown) => (typeof v === 'string' ? v : '');
/** reason 是对方给的结束原因；done 为真才算写完，不认识的和没给的都不算 */
interface Answer { text: string; reason: string; done: boolean; cut?: boolean; refused?: boolean }
interface Protocol {
  path: (t: ModelTarget) => string;
  headers: (key: string) => Record<string, string>;
  body: (t: ModelTarget, r: ModelRequest) => Json;
  /** 不是这种接口的内容时返回 null */
  read: (reply: Json) => Answer | null;
}

const PROTOCOLS: Record<ModelApi, Protocol> = {
  openai: {
    path: () => '/chat/completions',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    // 不写长度上限：新旧服务用的参数名不同，写错会被拒绝
    body: ({ model }, { system, prompt }) => ({ model, messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }] }),
    read: (reply) => {
      const choice = list(reply.choices)[0];
      if (!choice) return null;
      const message = object(choice.message);
      const reason = string(choice.finish_reason);
      return { text: string(message.content), reason, done: reason === 'stop', cut: reason === 'length', refused: reason === 'content_filter' || Boolean(message.refusal) };
    },
  },
  anthropic: {
    path: ({ url }) => `${/\/v1$/.test(url) ? '' : '/v1'}/messages`,
    // 兼容 Anthropic 的服务多半只认这个版本；这里用到的内容在新旧版本里相同
    headers: (key) => ({ 'x-api-key': key }),
    body: ({ model }, { system, prompt }) => ({ model, max_tokens: MAX_TOKENS, ...(system ? { system } : {}), messages: [{ role: 'user', content: prompt }] }),
    read: (reply) => {
      if (!Array.isArray(reply.content)) return null;
      const reason = string(reply.stop_reason);
      return {
        text: list(reply.content).filter((b) => b.type === 'text').map((b) => string(b.text)).join(''),
        reason, done: reason === 'end_turn' || reason === 'stop_sequence', cut: reason === 'max_tokens' || reason === 'model_context_window_exceeded', refused: reason === 'refusal',
      };
    },
  },
  gemini: {
    path: ({ url, model }) => `${/\/v1(?:beta)?$/.test(url) ? '' : '/v1beta'}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`,
    headers: (key) => ({ 'x-goog-api-key': key }),
    body: (_, { system, prompt }) => ({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
    read: (reply) => {
      if (reply.blockReason || object(reply.promptFeedback).blockReason) return { text: '', reason: '', done: false, refused: true };
      const candidate = list(reply.candidates)[0];
      if (!candidate) return null;
      const reason = string(candidate.finishReason);
      // 思考过程不是答案
      return {
        text: list(object(candidate.content).parts).filter((p) => p.thought !== true).map((p) => string(p.text)).join(''), reason, done: reason === 'STOP',
        cut: reason === 'MAX_TOKENS' || reason === 'CONTINUATION', refused: ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(reason),
      };
    },
  },
};

/** 对方的说明里有密钥的任何一段时，整句不用 */
function reveals(text: string, key: string | null): boolean {
  if (!key) return false;
  const size = Math.min(6, key.length);
  for (let i = 0; i + size <= key.length; i++) if (text.includes(key.slice(i, i + size))) return true;
  return false;
}

function refusal(status: number, body: string, key: string | null): string {
  if (status >= 300 && status < 400) return '对方要求转到别的地址，没有跟随，请填写最终的地址';
  if (status === 401 || status === 403) return '密钥不对，或没有使用这个模型的权限';
  const reason = status === 404 ? '没有找到，请核对接口、地址和模型'
    : status === 429 ? '对方限制了请求次数，或额度已用完'
    : status >= 500 ? `对方服务出错（${status}）`
    : `对方不接受这个请求（${status}），请核对接口和模型`;
  let said = '';
  try {
    const reply = object(JSON.parse(body));
    said = (string(object(reply.error).message) || string(reply.error) || string(reply.message)).replace(/\s+/g, ' ').trim();
  } catch { /* 不是 JSON 的不引用 */ }
  return said && !reveals(said, key) ? `${reason}。对方说明：${said.slice(0, 300)}` : reason;
}

/** 返回答案正文。没有完整答案一律报错，不把半截内容当作结果 */
export async function callModel(target: ModelTarget, request: ModelRequest, { fetch: send = fetch, timeout = TIMEOUT }: CallOptions = {}): Promise<string> {
  const { api, url, key } = target;
  const protocol = PROTOCOLS[api];
  const fail = (why: string, rejected = false) => new ModelCallError(`调用没有成功：${why}`, rejected);
  const unusable = (why: string) => new ModelAnswerError(`调用没有成功：${why}`);
  let status: number;
  let body: string;
  try {
    const response = await send(`${url}${protocol.path(target)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(api === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}), ...(key ? protocol.headers(key) : {}) },
      body: JSON.stringify(protocol.body(target, request)),
      // 跟随转向会把密钥带到别的地址
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
    });
    status = response.status;
    body = await response.text();
  } catch (e) {
    // 原来的错误可能带有请求内容，不往外传
    throw fail((e as Error).name === 'TimeoutError' ? `等待超过 ${Math.round(timeout / 1000)} 秒没有回应` : '连不上，请核对地址和网络');
  }
  if (status < 200 || status >= 300) throw fail(refusal(status, body, key), [400, 413, 422].includes(status));
  let answer: Answer | null = null;
  try {
    answer = protocol.read(object(JSON.parse(body)));
  } catch { /* 下面一并说明 */ }
  if (!answer) throw fail('返回的内容不是这种接口的格式，请核对接口和地址');
  if (answer.refused) throw unusable('模型拒绝回答');
  if (answer.cut) throw unusable('回答太长，没有写完');
  if (!answer.done) {
    const reason = answer.reason.replace(/\s+/g, ' ').slice(0, 100);
    // 多半是对方中途断了，不能算这件专利拆不了
    throw fail(`回答没有写完${!reason ? '，对方没有说明结束原因' : reveals(reason, key) ? '' : `，对方给的结束原因是 ${reason}`}`);
  }
  if (!answer.text.trim()) throw unusable('模型没有给出内容');
  return answer.text;
}
