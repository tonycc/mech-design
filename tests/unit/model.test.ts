import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { callModel, fetchModelIds, isSecret, type ModelTarget, newSecret, seal, unseal } from '@mech-design/server';
import { isSameModel, METHODS, MODEL_STEPS, type ModelApi, ModelCreate, ModelUpdate } from '@mech-design/shared';
import { ensureModelSecret } from '../../scripts/model-secret.ts';

const KEY = 'test-key-0123456789abcdef';
const good = { name: '模型甲', api: 'openai', url: 'https://llm.example.test/v1', model: 'model-a' };
const problems = (change: object, key?: string) => {
  const r = ModelCreate.safeParse({ settings: { ...good, ...change }, ...(key === undefined ? {} : { key }) });
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

it('填写完整的通过，密钥可以不填，末尾的斜杠去掉', () => {
  expect(problems({})).toEqual([]);
  expect(problems({ url: 'http://127.0.0.1:8000/v1' }, KEY)).toEqual([]);
  expect(ModelCreate.parse({ settings: { ...good, url: ' https://a.test/v1// ' } }).settings.url).toBe('https://a.test/v1');
  expect(ModelUpdate.safeParse({ settings: good }).success).toBe(false);
});
it.each<[string, object, string]>([
  ['没有名称', { name: ' ' }, '没有填写名称'],
  ['接口不认识', { api: 'other' }, '没有选择接口'],
  ['地址不是网址', { url: 'llm.example.test' }, '地址须以 http'],
  ['地址不是 http', { url: 'file:///etc/passwd' }, '地址须以 http'],
  ['地址带密码', { url: 'https://u:p@llm.example.test' }, '地址不能带'],
  ['地址带参数', { url: 'https://llm.example.test/v1?key=x' }, '地址不能带'],
  ['地址写到了调用路径', { url: 'https://llm.example.test/v1/chat/completions' }, '去掉最后一段'],
  ['没有模型', { model: '' }, '没有填写模型'],
])('%s会报错', (_, change, message) => {
  expect(problems(change)).toEqual([expect.stringContaining(message)]);
});
it.each([['有换行', 'abc\ndef'], ['有中文', '密钥abc'], ['有空格', 'abc def']])('密钥%s会报错，说明里没有密钥', (_, key) => {
  expect(problems({}, key)).toEqual(['密钥只能是英文字母、数字和符号，中间不能有空格']);
});

it('处理方法里由模型做的步骤，与能设置模型的步骤完全一致', () => {
  const used = Object.values(METHODS).flatMap((m) => m.steps).flatMap((s) => (typeof s.by === 'string' ? [] : [s.by.model]));
  // 专利和文档都要复核设计知识
  expect([...new Set(used)]).toEqual(MODEL_STEPS);
  for (const { steps } of Object.values(METHODS)) expect(new Set(steps.map((s) => s.name)).size).toBe(steps.length);
});
it('同一个模型配了两次，也算同模型', () => {
  expect(isSameModel({ model: 'Model-A' }, { model: 'model-a' })).toBe(true);
  expect(isSameModel({ model: 'model-a' }, { model: 'model-b' })).toBe(false);
});

it('加密后看不到原文，每次结果不同；主密钥不对、丢失或内容被改时读不出', () => {
  const secret = newSecret();
  const [a, b] = [seal(KEY, secret), seal(KEY, secret)];
  expect(a).not.toBe(b);
  expect(Buffer.from(a, 'base64').toString('latin1')).not.toContain(KEY);
  expect(unseal(a, secret)).toBe(KEY);
  const changed = Buffer.from(a, 'base64');
  changed[changed.length - 1]! ^= 1;
  expect([unseal(a, newSecret()), unseal(a, undefined), unseal(changed.toString('base64'), secret), unseal('', secret)]).toEqual([null, null, null, null]);
  for (const wrong of [undefined, '', 'short']) expect(() => seal(KEY, wrong)).toThrow('MODEL_KEY_SECRET');
});
it('环境文件没有主密钥时补上，其余内容和权限不变；已有的不换；写坏了会报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mech-env-'));
  try {
    const file = join(dir, '.env');
    writeFileSync(file, 'DB_PASSWORD=x', { mode: 0o600 });
    expect(ensureModelSecret(file)).toBe(true);
    const text = readFileSync(file, 'utf8');
    const [first, second] = text.split('\n');
    expect(first).toBe('DB_PASSWORD=x');
    expect(isSecret(second!.replace('MODEL_KEY_SECRET=', ''))).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(ensureModelSecret(file)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(text);
    writeFileSync(file, 'MODEL_KEY_SECRET=broken-value');
    expect(() => ensureModelSecret(file)).toThrow(/^(?!.*broken-value).*64 位十六进制/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

const reply = (body: unknown, init?: ResponseInit) => new Response(typeof body === 'string' ? body : JSON.stringify(body), init);
const target = (api: ModelApi, url = 'https://llm.example.test', key: string | null = KEY): ModelTarget => ({ api, url, model: 'model/a', key });
const ask = async (t: ModelTarget, answer: Response) => {
  const sent: { url: string; init: RequestInit }[] = [];
  const text = await callModel(t, { system: '规则', prompt: '问题' }, { fetch: async (url, init) => { sent.push({ url: String(url), init: init! }); return answer; } });
  return { text, url: sent[0]!.url, headers: sent[0]!.init.headers as Record<string, string>, body: JSON.parse(String(sent[0]!.init.body)) as object, redirect: sent[0]!.init.redirect };
};
const json = { 'content-type': 'application/json' };

it('OpenAI 兼容接口：地址、密钥、内容和答案', async () => {
  expect(await ask(target('openai', 'https://llm.example.test/v1'), reply({ choices: [{ finish_reason: 'stop', message: { content: '答案' } }] }))).toEqual({
    text: '答案', url: 'https://llm.example.test/v1/chat/completions', headers: { ...json, authorization: `Bearer ${KEY}` }, redirect: 'manual',
    body: { model: 'model/a', messages: [{ role: 'system', content: '规则' }, { role: 'user', content: '问题' }] },
  });
});
it.each(['https://llm.example.test', 'https://llm.example.test/v1'])('Anthropic 接口，地址写 %s：只取正文，不取思考过程', async (url) => {
  expect(await ask(target('anthropic', url), reply({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '想' }, { type: 'text', text: '答' }, { type: 'text', text: '案' }] }))).toEqual({
    text: '答案', url: 'https://llm.example.test/v1/messages', headers: { ...json, 'x-api-key': KEY, 'anthropic-version': '2023-06-01' }, redirect: 'manual',
    body: { model: 'model/a', max_tokens: 16_000, system: '规则', messages: [{ role: 'user', content: '问题' }] },
  });
});
it.each(['https://llm.example.test', 'https://llm.example.test/v1beta'])('Gemini 接口，地址写 %s：密钥不放在网址里，不取思考过程', async (url) => {
  expect(await ask(target('gemini', url), reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '想', thought: true }, { text: '答案' }] } }] }))).toEqual({
    text: '答案', url: 'https://llm.example.test/v1beta/models/model%2Fa:generateContent', headers: { ...json, 'x-goog-api-key': KEY }, redirect: 'manual',
    body: { systemInstruction: { parts: [{ text: '规则' }] }, contents: [{ role: 'user', parts: [{ text: '问题' }] }] },
  });
});
const idsOf = (api: ModelApi, answer: Response) => fetchModelIds(target(api), { fetch: async () => answer }).then((r) => r.ids, (e: Error) => e.message);
it('模型列表去重、排序，不列不能对话的和不能填写的', async () => {
  expect(await idsOf('openai', reply({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }, { id: '' }, { id: 'x\ny' }, {}] }))).toEqual(['a', 'b']);
  expect(await idsOf('openai', reply([{ id: 'b' }, { id: 'a' }]))).toEqual(['a', 'b']);
  expect(await idsOf('gemini', reply({ models: [{ name: 'models/chat', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] }))).toEqual(['chat']);
});
it.each<[string, Response, string]>([
  ['对方没有这个功能', reply('x', { status: 404 }), '这个地址没有提供模型列表'],
  ['对方不支持读取', reply('x', { status: 405 }), '这个地址没有提供模型列表'],
  ['密钥不对', reply('x', { status: 401 }), '密钥不对，或没有读取模型列表的权限'],
  ['格式不对', reply('<html>'), '不是这种接口的格式'],
  ['一个也没有', reply({ data: [] }), '没有列出任何模型'],
  ['说明里带有密钥', reply({ error: { message: `bad ${KEY}` } }, { status: 400 }), '没有取到模型列表：对方不接受这个请求（400），请核对接口和地址'],
])('取模型列表时%s，写明原因', async (_, answer, message) => {
  const said = await idsOf('openai', answer);
  expect(said).toContain(message);
  expect(said).not.toContain(KEY);
});
const paged = async (api: ModelApi, page: (n: number) => object) => {
  const urls: string[] = [];
  const found = await fetchModelIds(target(api), { fetch: async (url) => { urls.push(String(url).split('/models')[1]!); return reply(page(urls.length)); } });
  return { urls, ...found };
};
it('模型列表分页的取到最后一页', async () => {
  const data = (n: number) => ({ data: [{ id: `m${n}` }], has_more: n < 2, last_id: `m${n}` });
  expect(await paged('anthropic', data)).toEqual({ urls: ['?limit=1000', '?limit=1000&after_id=m1'], ids: ['m1', 'm2'], partial: false });
  expect(await paged('openai', data)).toEqual({ urls: ['', '?after=m1'], ids: ['m1', 'm2'], partial: false });
  expect(await paged('gemini', (n) => ({ models: [{ name: `models/m${n}` }], ...(n < 2 ? { nextPageToken: 'a/b' } : {}) })))
    .toEqual({ urls: ['?pageSize=1000', '?pageSize=1000&pageToken=a%2Fb'], ids: ['m1', 'm2'], partial: false });
});
it('页数太多、没给下一页标记或总给同一页时停下，注明没有取全', async () => {
  const more = (last_id?: string) => ({ data: [{ id: 'm' }], has_more: true, last_id });
  const seen = await Promise.all([paged('anthropic', (n) => more(`m${n}`)), paged('openai', () => more()), paged('openai', () => more('m'))]);
  expect(seen.map((r) => [r.urls.length, r.ids, r.partial])).toEqual([[10, ['m'], true], [1, ['m'], true], [2, ['m'], true]]);
});
it('没有密钥的不发认证信息', async () => {
  const { headers } = await ask(target('openai', undefined, null), reply({ choices: [{ finish_reason: 'stop', message: { content: '答案' } }] }));
  expect(headers).toEqual(json);
});

const failed = (t: ModelTarget, answer: Response) => ask(t, answer).then(() => '没有报错', (e: Error) => e.message);
it.each<[string, ModelApi, unknown, string]>([
  ['没写完', 'openai', { choices: [{ finish_reason: 'length', message: { content: '半' } }] }, '没有写完'],
  ['没写完', 'anthropic', { stop_reason: 'max_tokens', content: [{ type: 'text', text: '半' }] }, '没有写完'],
  ['没写完', 'gemini', { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '半' }] } }] }, '没有写完'],
  ['拒绝回答', 'openai', { choices: [{ finish_reason: 'stop', message: { content: null, refusal: 'no' } }] }, '拒绝回答'],
  ['拒绝回答', 'anthropic', { stop_reason: 'refusal', content: [] }, '拒绝回答'],
  ['拒绝回答', 'gemini', { promptFeedback: { blockReason: 'SAFETY' } }, '拒绝回答'],
  ['中途被拦', 'gemini', { candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: '半' }] } }] }, '拒绝回答'],
  ['没有内容', 'openai', { choices: [{ finish_reason: 'stop', message: { content: ' ' } }] }, '没有给出内容'],
  ['只有思考', 'anthropic', { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '想' }] }, '没有给出内容'],
  ['格式不对', 'anthropic', { choices: [] }, '不是这种接口的格式'],
  ['不是 JSON', 'gemini', '<html>', '不是这种接口的格式'],
])('%s的不算成功（%s）', async (_, api, body, message) => {
  expect(await failed(target(api), reply(body))).toContain(message);
});
const ended: Record<ModelApi, (reason: unknown, text?: string) => object> = {
  openai: (finish_reason, content = '只有一半') => ({ choices: [{ finish_reason, message: { content } }] }),
  anthropic: (stop_reason, text = '只有一半') => ({ stop_reason, content: [{ type: 'text', text }] }),
  gemini: (finishReason, text = '只有一半') => ({ candidates: [{ finishReason, content: { parts: [{ text }] } }] }),
};
it.each(Object.keys(ended) as ModelApi[])('%s 接口的结束原因不认识或没有给出时，不当作写完', async (api) => {
  expect(await failed(target(api), reply(ended[api]('insufficient_system_resource')))).toBe('调用没有成功：回答没有写完，对方给的结束原因是 insufficient_system_resource');
  for (const none of [undefined, null, '']) expect(await failed(target(api), reply(ended[api](none)))).toBe('调用没有成功：回答没有写完，对方没有说明结束原因');
  expect(await failed(target(api), reply(ended[api](`x ${KEY}`)))).toBe('调用没有成功：回答没有写完');
});
it('Anthropic 遇到停止词结束的算写完', async () => {
  expect((await ask(target('anthropic'), reply(ended.anthropic('stop_sequence', '答案')))).text).toBe('答案');
});
it.each([[302, '没有跟随'], [401, '密钥不对'], [403, '密钥不对'], [404, '没有找到'], [400, '不接受这个请求（400）'], [429, '额度已用完'], [503, '对方服务出错（503）']])('对方返回 %i 时写明原因', async (status, message) => {
  expect(await failed(target('openai'), reply('x', { status }))).toContain(message);
});
it('引用对方的说明；说明里带有密钥的整句不用，只露出一段也不行', async () => {
  const said = (message: string) => failed(target('openai'), reply({ error: { message } }, { status: 400 }));
  expect(await said('credit balance is too low')).toContain('对方说明：credit balance is too low');
  for (const leak of [KEY, `${KEY.slice(0, 7)}***`, `***${KEY.slice(-6)}`]) expect(await said(`bad key ${leak}`)).toBe('调用没有成功：对方不接受这个请求（400），请核对接口和模型');
});
it('连不上和超时写明原因，不带出原来的错误', async () => {
  const broken = (e: Error) => callModel(target('openai'), { prompt: 'x' }, { timeout: 2000, fetch: () => Promise.reject(e) });
  await expect(broken(new Error(`bad header ${KEY}`))).rejects.toThrow(/^调用没有成功：连不上，请核对地址和网络$/);
  await expect(broken(new DOMException('x', 'TimeoutError'))).rejects.toThrow('等待超过 2 秒没有回应');
});
