// 用同一种写法调用三种接口。密钥只放在请求头里，出错时的说明不带出密钥

import { isModelId, type ModelApi } from '@mech-design/shared';
import { UserError } from '../db/client.ts';

export interface ModelTarget { api: ModelApi; url: string; model: string; key: string | null }
export interface ModelImage { type: 'image/jpeg' | 'image/png'; /** base64，不带 data: 前缀 */ data: string }
export interface ModelRequest { system?: string; prompt: string; images?: ModelImage[] }
export interface CallOptions { fetch?: typeof fetch; timeout?: number }

/** 接通了，但这一次的回答不能用；换个问法或再问一次可能就好，与地址、密钥和网络无关 */
export class ModelAnswerError extends UserError {
  /** 太长而没有写完：问得少一些可能就好 */
  readonly cut: boolean;
  constructor(message: string, cut = false) {
    super(message);
    this.cut = cut;
  }
}
/** 没有调用成功。rejected 表示对方不接受这一次的内容，换一件可能就好；broken 表示超时、对方出错或中途断开，分不清是这一件还是整个服务的问题；其余多半每件都会这样 */
export class ModelCallError extends UserError {
  readonly rejected: boolean;
  readonly broken: boolean;
  constructor(message: string, rejected = false, broken = false) {
    super(message);
    this.rejected = rejected;
    this.broken = broken;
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
  /** after 是上一页给出的下一页标记 */
  listPath: (url: string, after: string) => string;
  /** 列出的模型；不是这种接口的内容时返回 null */
  list: (reply: unknown) => string[] | null;
  /** 还有下一页时给出标记；说还有、却没给标记的返回空字符串 */
  next: (reply: Json) => string | undefined;
}

/** 有的兼容服务直接返回数组，没有外层的 data */
const ids = (reply: unknown) => {
  const data = Array.isArray(reply) ? reply : object(reply).data;
  return Array.isArray(data) ? list(data).map((m) => string(m.id)) : null;
};
const lastId = (reply: Json) => (reply.has_more === true ? string(reply.last_id) : undefined);

const PROTOCOLS: Record<ModelApi, Protocol> = {
  openai: {
    path: () => '/chat/completions',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    // 不写长度上限：新旧服务用的参数名不同，写错会被拒绝
    body: ({ model }, { system, prompt, images }) => ({
      model,
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: images?.length ? [{ type: 'text', text: prompt }, ...images.map(({ type, data }) => ({ type: 'image_url', image_url: { url: `data:${type};base64,${data}` } }))] : prompt },
      ],
    }),
    read: (reply) => {
      const choice = list(reply.choices)[0];
      if (!choice) return null;
      const message = object(choice.message);
      const reason = string(choice.finish_reason);
      return { text: string(message.content), reason, done: reason === 'stop', cut: reason === 'length', refused: reason === 'content_filter' || Boolean(message.refusal) };
    },
    listPath: (_, after) => `/models${after && `?after=${encodeURIComponent(after)}`}`,
    list: ids,
    next: lastId,
  },
  anthropic: {
    path: ({ url }) => `${/\/v1$/.test(url) ? '' : '/v1'}/messages`,
    // 兼容 Anthropic 的服务多半只认这个版本；这里用到的内容在新旧版本里相同
    headers: (key) => ({ 'x-api-key': key }),
    // 官方建议图片放在文字前面
    body: ({ model }, { system, prompt, images }) => ({
      model, max_tokens: MAX_TOKENS, ...(system ? { system } : {}),
      messages: [{ role: 'user', content: images?.length ? [...images.map(({ type, data }) => ({ type: 'image', source: { type: 'base64', media_type: type, data } })), { type: 'text', text: prompt }] : prompt }],
    }),
    read: (reply) => {
      if (!Array.isArray(reply.content)) return null;
      const reason = string(reply.stop_reason);
      return {
        text: list(reply.content).filter((b) => b.type === 'text').map((b) => string(b.text)).join(''),
        reason, done: reason === 'end_turn' || reason === 'stop_sequence', cut: reason === 'max_tokens' || reason === 'model_context_window_exceeded', refused: reason === 'refusal',
      };
    },
    // 每页最多 1000 个，不写只给 20 个
    listPath: (url, after) => `${/\/v1$/.test(url) ? '' : '/v1'}/models?limit=1000${after && `&after_id=${encodeURIComponent(after)}`}`,
    list: ids,
    next: lastId,
  },
  gemini: {
    path: ({ url, model }) => `${/\/v1(?:beta)?$/.test(url) ? '' : '/v1beta'}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`,
    headers: (key) => ({ 'x-goog-api-key': key }),
    body: (_, { system, prompt, images = [] }) => ({
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: prompt }, ...images.map(({ type, data }) => ({ inlineData: { mimeType: type, data } }))] }],
    }),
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
    listPath: (url, after) => `${/\/v1(?:beta)?$/.test(url) ? '' : '/v1beta'}/models?pageSize=1000${after && `&pageToken=${encodeURIComponent(after)}`}`,
    // 只能算向量等不能对话的不列
    list: (reply) => (Array.isArray(object(reply).models)
      ? list(object(reply).models).filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent')).map((m) => string(m.name).replace(/^models\//, ''))
      : null),
    next: (reply) => string(reply.nextPageToken) || undefined,
  },
};

/** 对方的说明里有密钥的任何一段时，整句不用 */
function reveals(text: string, key: string | null): boolean {
  if (!key) return false;
  const size = Math.min(6, key.length);
  for (let i = 0; i + size <= key.length; i++) if (text.includes(key.slice(i, i + size))) return true;
  return false;
}

/** listing 表示在取模型列表，这时还没有选模型 */
function refusal(status: number, body: string, key: string | null, listing: boolean): string {
  if (status >= 300 && status < 400) return '对方要求转到别的地址，没有跟随，请填写最终的地址';
  if (status === 401 || status === 403) return `密钥不对，或没有${listing ? '读取模型列表' : '使用这个模型'}的权限`;
  if (listing && [404, 405, 501].includes(status)) return '这个地址没有提供模型列表，请核对接口和地址';
  const reason = status === 404 ? '没有找到，请核对接口、地址和模型'
    : status === 429 ? '对方限制了请求次数，或额度已用完'
    : status >= 500 ? `对方服务出错（${status}）`
    : `对方不接受这个请求（${status}），请核对接口和${listing ? '地址' : '模型'}`;
  let said = '';
  try {
    const reply = object(JSON.parse(body));
    said = (string(object(reply.error).message) || string(reply.error) || string(reply.message)).replace(/\s+/g, ' ').trim();
  } catch { /* 不是 JSON 的不引用 */ }
  return said && !reveals(said, key) ? `${reason}。对方说明：${said.slice(0, 300)}` : reason;
}

type Fail = (why: string, rejected?: boolean, broken?: boolean) => ModelCallError;
type Place = Pick<ModelTarget, 'api' | 'url' | 'key'>;

/** 发出一次请求，返回成功时的原文；body 为空的是读取 */
async function request({ api, url, key }: Place, path: string, body: Json | undefined, fail: Fail, { fetch: send = fetch, timeout = TIMEOUT }: CallOptions): Promise<string> {
  let status: number;
  let text: string;
  try {
    const response = await send(`${url}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(api === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}), ...(key ? PROTOCOLS[api].headers(key) : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      // 跟随转向会把密钥带到别的地址
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
    });
    status = response.status;
    text = await response.text();
  } catch (e) {
    // 原来的错误可能带有请求内容，不往外传
    throw fail((e as Error).name === 'TimeoutError' ? `等待超过 ${Math.round(timeout / 1000)} 秒没有回应` : '连不上，请核对地址和网络', false, (e as Error).name === 'TimeoutError');
  }
  if (status < 200 || status >= 300) throw fail(refusal(status, text, key, !body), [400, 413, 422].includes(status), status >= 500);
  return text;
}

const MAX_PAGES = 10;
/** 列出这个地址能用的模型。partial 表示对方还有，没有取全 */
export async function fetchModelIds(place: Place, options: CallOptions = {}): Promise<{ ids: string[]; partial: boolean }> {
  const fail: Fail = (why) => new ModelCallError(`没有取到模型列表：${why}`);
  const protocol = PROTOCOLS[place.api];
  const all = new Set<string>();
  const seen = new Set<string>();
  let after: string | undefined = '';
  for (let page = 0; page < MAX_PAGES && after !== undefined; page++) {
    const body = await request(place, protocol.listPath(place.url, after), undefined, fail, options);
    let reply: unknown;
    try {
      reply = JSON.parse(body);
    } catch { /* 下面一并说明 */ }
    const found = protocol.list(reply);
    if (!found) throw fail('返回的内容不是这种接口的格式，请核对接口和地址');
    for (const id of found) if (isModelId(id)) all.add(id);
    seen.add(after);
    after = protocol.next(object(reply));
    // 没给标记，或给的还是前面那页，再取也是重复的
    if (after !== undefined && seen.has(after)) break;
  }
  if (!all.size) throw fail('对方没有列出任何模型，请核对密钥的权限');
  return { ids: [...all].sort(), partial: after !== undefined };
}

/** 返回答案正文。没有完整答案一律报错，不把半截内容当作结果 */
export async function callModel(target: ModelTarget, question: ModelRequest, options: CallOptions = {}): Promise<string> {
  const { api, key } = target;
  const protocol = PROTOCOLS[api];
  const fail: Fail = (why, rejected = false, broken = false) => new ModelCallError(`调用没有成功：${why}`, rejected, broken);
  const unusable = (why: string, cut = false) => new ModelAnswerError(`调用没有成功：${why}`, cut);
  const body = await request(target, protocol.path(target), protocol.body(target, question), fail, options);
  let answer: Answer | null = null;
  try {
    answer = protocol.read(object(JSON.parse(body)));
  } catch { /* 下面一并说明 */ }
  if (!answer) throw fail('返回的内容不是这种接口的格式，请核对接口和地址');
  if (answer.refused) throw unusable('模型拒绝回答');
  if (answer.cut) throw unusable('回答太长，没有写完', true);
  if (!answer.done) {
    const reason = answer.reason.replace(/\s+/g, ' ').slice(0, 100);
    // 多半是对方中途断了，不能算这件专利拆不了
    throw fail(`回答没有写完${!reason ? '，对方没有说明结束原因' : reveals(reason, key) ? '' : `，对方给的结束原因是 ${reason}`}`, false, true);
  }
  if (!answer.text.trim()) throw unusable('模型没有给出内容');
  return answer.text;
}
