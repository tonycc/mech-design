// 第三方工具接入：用官方客户端走真实的 HTTP，新旧两代协议各查一遍
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { MCP_TOOL_NAMES } from '@mech-design/shared';
import { type Api, buildApp, collectionSchema, connect, type Db, hasPgroonga, holdConclusion, migrateAll, schema } from '@mech-design/server';
import { readLibrary, replaceLibrary } from '@mech-design/wiki-compiler';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '../library.ts';
import { signedIn } from '../login.ts';

const admin = connect();
const name = `mech_test_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${name}`;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let as: Record<'platform_lead' | 'rd_lead' | 'engineer', ReturnType<typeof signedIn>>;
let endpoint: URL;
let token: string;
const search = await hasPgroonga(admin.db);

beforeAll(async () => {
  await admin.db.execute(sql`create database ${sql.identifier(name)}`);
  ({ db, close } = connect(url.href));
  await migrateAll(db, { withoutSearch: !search, collection: true });
  await replaceLibrary(db, readLibrary(DEMO));
  app = buildApp({ db, collection: true, today: () => '2026-12-23' });
  await app.listen({ host: '127.0.0.1', port: 0 });
  endpoint = new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`);
  as = { platform_lead: signedIn(app, db, 'platform_lead'), rd_lead: signedIn(app, db, 'rd_lead'), engineer: signedIn(app, db, 'engineer') };
  token = await newToken('engineer');
});
afterEach(async () => {
  await db.delete(schema.customerRegisterChecks);
  await db.delete(schema.domainOverrides);
  await db.delete(collectionSchema.reviewItems);
  await db.delete(collectionSchema.uploadedFiles);
});
afterAll(async () => {
  await app?.close();
  await close?.();
  await admin.db.execute(sql`drop database if exists ${sql.identifier(name)}`);
  await admin.close();
});

type Era = 'legacy' | 'auto';
type Who = keyof typeof as;
const request = async (who: Who, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) => {
  const r = await as[who].inject({ method, url: `/api/${path}`, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
async function newToken(who: Who, label = '示例工具') {
  const { status, body } = await request(who, 'POST', 'mcp/tokens', { name: label });
  expect(status).toBe(200);
  return body.token as string;
}
async function connected<T>(work: (client: Client) => Promise<T>, { era = 'legacy', bearer = token }: { era?: Era; bearer?: string } = {}): Promise<T> {
  const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: era } });
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }));
  try {
    return await work(client);
  } finally {
    await client.close();
  }
}
const raw = (tool: string, args: object = {}, era: Era = 'legacy') => connected((c) => c.callTool({ name: tool, arguments: args as Record<string, unknown> }), { era });
const text = (r: Awaited<ReturnType<typeof raw>>) => (r.content as { text: string }[]).map((c) => c.text).join('\n');
/** 成功的查询：结构化数据与文本相同，并带上每次都要给的内容 */
async function ask(tool: string, args: object = {}, era: Era = 'legacy'): Promise<any> {
  const r = await raw(tool, args, era);
  expect(r.isError, text(r)).toBeFalsy();
  expect(JSON.parse(text(r))).toEqual(r.structuredContent);
  expect(r.structuredContent).toMatchObject({ notice: '未经专利代理人审核，外观设计未筛查', scope: { note: expect.stringContaining('只查了库里已有的专利，不代表没有风险'), countries: expect.any(Array) } });
  return r.structuredContent;
}
const refused = async (tool: string, args: object = {}) => {
  try {
    const r = await raw(tool, args);
    return r.isError ? text(r) : null;
  } catch (e) {
    return (e as Error).message;
  }
};
const lastCall = async () => (await request('platform_lead', 'GET', 'mcp/calls')).body.rows[0] as Api['mcpCalls']['rows'][number];
const US = 'US90000001';
const SECRET = { registerName: '内部登记簿名', queryRef: 'Q-SECRET-1', checkedBy: '内部查册人', checkedOn: '2026-12-19', note: '内部备注' };
const customerCheck = async (statusLight: string, docId = US, country = 'US') => {
  const { publications } = (await request('rd_lead', 'GET', `patents/${docId}`)).body.patent;
  expect((await request('rd_lead', 'POST', `patents/${docId}/customer-checks/${country}`, { ...SECRET, statusLight, publications })).status).toBe(200);
};

describe('协议', () => {
  it.each(['legacy', 'auto'] as const)('%s：能连接，列出全部工具，除报错外都是只读的，都有输入输出格式和使用规则', async (era) => {
    await connected(async (client) => {
      expect(client.getProtocolEra()).toBe(era === 'auto' ? 'modern' : 'legacy');
      expect(client.getInstructions()).toContain('查出 0 件不等于没有风险');
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
      for (const t of tools) {
        expect(t).toMatchObject({ annotations: { readOnlyHint: t.name !== 'report_error', destructiveHint: false }, inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'object' } });
        expect(t.inputSchema.properties).not.toHaveProperty('brief_id');
        if (t.name !== 'report_error') expect(Object.keys(t.outputSchema!.properties!)).toEqual(expect.arrayContaining(['scope', 'notice']));
      }
    }, { era });
    expect((await ask('fetch_jurisdiction_fto_set', { countries: ['US'] }, era)).total).toBe(1);
  });
  it('GET 和 DELETE 不提供会话，内容过大的拒绝', async () => {
    const headers = { authorization: `Bearer ${token}` };
    for (const method of ['GET', 'DELETE']) expect((await fetch(endpoint, { method, headers })).status).toBe(405);
    expect((await fetch(endpoint, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ x: 'x'.repeat(300_000) }) })).status).toBe(413);
  });
});

describe('令牌', () => {
  const post = (headers: Record<string, string>) => fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  it('没有令牌、令牌不对都拒绝；登录用的 cookie 不能代替令牌，令牌也不能用来登录门户', async () => {
    const none = await post({});
    expect([none.status, none.headers.get('www-authenticate')]).toEqual([401, 'Bearer']);
    expect((await post({ authorization: 'Bearer mech_mcp_wrong' })).status).toBe(401);
    expect((await as.engineer.inject({ method: 'POST', url: '/mcp', payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/catalog', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/catalog', headers: { cookie: `mech_session=${token}` } })).statusCode).toBe(401);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
  });
  it('其他网站上的页面不能调用', async () => {
    expect((await post({ authorization: `Bearer ${token}`, origin: 'https://example.com' })).status).toBe(403);
  });
  it('只在新建时给出一次，库里只存校验值', async () => {
    const made = await newToken('engineer', '  只看一次  ');
    const { body } = await request('engineer', 'GET', 'mcp/tokens');
    expect(body.find((t: { name: string }) => t.name === '只看一次')).toEqual({ id: expect.any(Number), name: '只看一次', owner: '测试账号', createdAt: expect.any(String), active: true });
    expect(JSON.stringify([body, await db.select().from(schema.mcpTokens)])).not.toContain(made);
    expect((await request('engineer', 'POST', 'mcp/tokens', { name: ' ' })).body.message).toBe('请填写名称');
  });
  it('停用后立即不能用；只能停用自己的，平台负责人能停用所有人的', async () => {
    const mine = await newToken('rd_lead', '研发的');
    const id = (await request('rd_lead', 'GET', 'mcp/tokens')).body[0].id;
    expect((await request('engineer', 'GET', 'mcp/tokens')).body.some((t: { id: number }) => t.id === id)).toBe(false);
    expect((await request('engineer', 'DELETE', `mcp/tokens/${id}`)).status).toBe(404);
    expect((await post({ authorization: `Bearer ${mine}` })).status).toBe(200);
    expect((await request('platform_lead', 'DELETE', `mcp/tokens/${id}`)).status).toBe(200);
    expect((await post({ authorization: `Bearer ${mine}` })).status).toBe(401);
    expect((await request('rd_lead', 'GET', 'mcp/tokens')).body.find((t: { id: number }) => t.id === id).active).toBe(false);
  });
  it('账号停用时令牌一并失效，重新启用也不恢复', async () => {
    const mine = await newToken('rd_lead', '随账号');
    const [user] = await db.select().from(schema.users).where(eq(schema.users.username, 'test-rd_lead'));
    // 停用会删掉会话，这个角色的登录以后还要用
    const sessions = await db.select().from(schema.userSessions).where(eq(schema.userSessions.userId, user!.id));
    for (const enabled of [false, true]) {
      expect((await request('platform_lead', 'PUT', `accounts/${user!.id}/state`, { enabled })).status).toBe(200);
      expect((await post({ authorization: `Bearer ${mine}` })).status).toBe(401);
    }
    await db.insert(schema.userSessions).values(sessions);
  });
  it('重设密码后令牌也失效', async () => {
    const [user] = await db.select().from(schema.users).where(eq(schema.users.username, 'test-rd_lead'));
    const sessions = await db.select().from(schema.userSessions).where(eq(schema.userSessions.userId, user!.id));
    const mine = await newToken('rd_lead', '重设前');
    expect((await request('platform_lead', 'PUT', `accounts/${user!.id}/password`, { password: 'new-password-123' })).status).toBe(200);
    expect((await post({ authorization: `Bearer ${mine}` })).status).toBe(401);
    await db.insert(schema.userSessions).values(sessions);
  });
  it('每个账号同时可用的令牌有上限', async () => {
    const used = (await request('platform_lead', 'GET', 'mcp/tokens')).body.length;
    expect(used).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) await newToken('platform_lead', `第 ${i} 个`);
    expect((await request('platform_lead', 'POST', 'mcp/tokens', { name: '多出来的' })).body.message).toContain('最多 20 个');
  });
});

describe('拒绝与记录', () => {
  it('写入和其他没有开放的工具都拒绝，并记下来', async () => {
    for (const tool of ['save_candidate_scheme', 'ingest_prototype_feedback', 'query_benchmarks_and_history']) {
      expect(await refused(tool, { brief_id: 'B-1' }), tool).toBeTruthy();
      expect(await lastCall()).toMatchObject({ tool, arguments: { brief_id: 'B-1' }, outcome: 'refused', token: '示例工具', owner: '测试账号' });
    }
  });
  it('不接受 brief_id 等客户数据的编号；参数太长的只记工具名', async () => {
    expect(await refused('fetch_jurisdiction_fto_set', { countries: ['US'], brief_id: 'B-1' })).toContain('brief_id');
    expect(await lastCall()).toMatchObject({ tool: 'fetch_jurisdiction_fto_set', outcome: 'refused' });
    expect(await refused('query_domain_evidences', { query: 'x'.repeat(5000) })).toBeTruthy();
    expect(await lastCall()).toMatchObject({ arguments: null, outcome: 'refused' });
  });
  it('成功和出错的都有记录，只记参数', async () => {
    await ask('navigate_domain_wiki', {});
    expect(await lastCall()).toMatchObject({ tool: 'navigate_domain_wiki', arguments: {}, outcome: 'ok' });
    expect(await refused('navigate_domain_wiki', { entry_type: 'source', slug: 'nothing' })).toBe('没有专利家族 nothing');
    expect(await lastCall()).toMatchObject({ outcome: 'failed' });
  });
  it('参数里有数据库存不了的字符也能记下来，不带出数据库的报错', async () => {
    expect(await refused('navigate_domain_wiki', { entry_type: 'source', slug: 'a\0b\ud800' })).toBe('查询出错，请联系平台负责人');
    expect(await lastCall()).toMatchObject({ arguments: { slug: 'ab\ufffd' }, outcome: 'failed' });
    expect(await refused('no\0tool', { x: '\0' })).toBeTruthy();
    expect(await lastCall()).toMatchObject({ tool: 'notool', outcome: 'refused' });
  });
  it('记录写不进去时不返回结果，也不带出数据库的报错', async () => {
    await db.execute(sql`alter table mcp_calls rename to hidden_calls`);
    try {
      for (const args of [{}, { entry_type: 'source', slug: 'nothing' }]) expect(await refused('navigate_domain_wiki', args)).not.toMatch(/insert|mcp_calls/);
      expect(await refused('navigate_domain_wiki')).toBe('查询出错，请联系平台负责人');
      expect(await refused('no_tool')).not.toMatch(/insert|mcp_calls/);
    } finally {
      await db.execute(sql`alter table hidden_calls rename to mcp_calls`);
    }
  });
  it('程序出错时不带出数据库的内容', async () => {
    await db.execute(sql`alter table patent_rights rename to hidden_rights`);
    try {
      expect(await refused('fetch_jurisdiction_fto_set', { countries: ['US'] })).toBe('查询出错，请联系平台负责人');
    } finally {
      await db.execute(sql`alter table hidden_rights rename to patent_rights`);
    }
  });
});

describe('按国家取专利', () => {
  it('件数、灯号和各国在库情况与门户一致', async () => {
    const countries = ['US', 'KR', 'CN', 'DE', 'FR'];
    const found = await ask('fetch_jurisdiction_fto_set', { countries });
    const portal: Api['patents'] = (await request('engineer', 'GET', `patents?countries=${countries.join(',')}`)).body;
    const flat = (found.families as any[]).flatMap((f) => f.patents.flatMap((p: any) => p.legal_status.flatMap((s: any) => s.countries.map((c: string) => [p.doc_id, c, s.light, s.status]))));
    expect(flat.sort()).toEqual(portal.families.flatMap((f) => f.patents.map((p) => [p.docId, p.country, p.light, p.reason])).sort());
    expect(found.total).toBe(new Set(flat.map(([id]) => id)).size);
    expect(found.scope.countries).toEqual(portal.stock.map((x) => ({ country: x.country, patents: x.patents, last_added_on: x.addedOn })));
    expect(found).toMatchObject({ total_families: portal.total, page: 1, pages_left: 0, scope: { note: expect.stringContaining('库里没有 CN 的专利，没有查到不等于没有') } });
    expect(found.families[0].patents[0]).toMatchObject({ error_reported: false, error_reports: [] });
  });
  it('没有查到时写明没有记录、在库 0 件', async () => {
    const found = await ask('fetch_jurisdiction_fto_set', { countries: ['BR'] });
    expect(found).toMatchObject({ total: 0, families: [], message: expect.stringContaining('没有记录'), scope: { note: expect.stringContaining('库里没有 BR 的专利'), countries: [{ country: 'BR', patents: 0, last_added_on: null }] } });
  });
  it('没有国家、写了地区局、仍写品类或部位的报错', async () => {
    expect(await refused('fetch_jurisdiction_fto_set', { countries: [] })).toContain('至少填写一个国家');
    expect(await refused('fetch_jurisdiction_fto_set', { countries: ['EP'] })).toContain('地区局');
    expect(await refused('fetch_jurisdiction_fto_set', { component_slots: ['wrong'], countries: ['US'] })).toContain('component_slots');
    expect(await refused('fetch_jurisdiction_fto_set')).toContain('countries');
  });
  it('没有摘要的给出独立权利要求原文并注明；复核有疑问的写出疑问', async () => {
    const family = eq(schema.patentDocuments.familyId, 'FAM-DEMO');
    const of = async () => (await ask('fetch_jurisdiction_fto_set', { countries: ['US'] })).families[0];
    expect(await of()).toMatchObject({ summary: expect.stringContaining('US9000001B2 权利要求 1：'), summary_note: expect.stringContaining('没有摘要') });
    try {
      await db.update(schema.patentDocuments).set({ summary: '两片页板由销轴连接' }).where(family);
      expect(await of()).toMatchObject({ summary: '两片页板由销轴连接', summary_note: null });
      await db.update(schema.patentDocuments).set({ summaryProblem: '漏了油槽' }).where(family);
      expect(await of()).toMatchObject({ summary: '两片页板由销轴连接', summary_note: '复核指出：漏了油槽' });
    } finally {
      await db.update(schema.patentDocuments).set({ summary: null, summaryProblem: null }).where(family);
    }
  });
  it('家族多时分页，每页都写明合计和还剩几页；接着读不重复也不漏，一个家族也不丢', async () => {
    const [document] = await db.select().from(schema.patentDocuments).where(eq(schema.patentDocuments.docId, US));
    const [right] = await db.select().from(schema.patentRights).where(eq(schema.patentRights.docId, US));
    const many = Array.from({ length: 30 }, (_, i) => `MANY-${String(i).padStart(2, '0')}`);
    // 第 7 个自己就超过一页
    await db.insert(schema.patentDocuments).values(many.map((id, i) => ({ ...document!, docId: id, familyId: `FAM-${id}`, summary: '摘要'.repeat(i === 7 ? 25_000 : 1500) })));
    await db.insert(schema.patentRights).values(many.map((id) => ({ ...right!, docId: id })));
    try {
      const pages: any[] = [];
      for (let page = 1; !pages.length || pages.at(-1).pages_left; page++) pages.push(await ask('fetch_jurisdiction_fto_set', { countries: ['US'], page }));
      expect(pages.length).toBeGreaterThan(3);
      expect(pages.map((p) => [p.total, p.total_families, p.pages_left, p.list_id])).toEqual(pages.map((_, i) => [31, 31, pages.length - 1 - i, pages[0].list_id]));
      expect(pages[0].instruction).toContain('请接着读第 2 页');
      expect(pages.flatMap((p) => p.families.map((f: any) => f.family_id)).sort()).toEqual(['FAM-DEMO', ...many.map((id) => `FAM-${id}`)].sort());
      for (const p of pages) if (p.families.length > 1) expect(JSON.stringify(p.families).length).toBeLessThan(42_000);
      expect(await refused('fetch_jurisdiction_fto_set', { countries: ['US'], page: pages.length + 1 })).toBe(`只有 ${pages.length} 页`);
    } finally {
      await db.execute(sql`delete from patent_rights where doc_id like 'MANY-%'`);
      await db.execute(sql`delete from patent_documents where doc_id like 'MANY-%'`);
    }
  });
  it.runIf(search)('关键词只标出命中的，不去掉其他专利', async () => {
    const [hit, miss] = [await ask('fetch_jurisdiction_fto_set', { countries: ['US'], keywords: '锥度' }), await ask('fetch_jurisdiction_fto_set', { countries: ['US'], keywords: '不存在的词' })];
    expect([hit.total, hit.families[0].matches_keywords, miss.total, miss.families[0].matches_keywords]).toEqual([1, true, 1, false]);
  });
});

describe('客户数据', () => {
  const everything = async () => [
    await ask('fetch_jurisdiction_fto_set', { countries: ['US', 'KR'] }),
    await ask('get_source_evidence_detail', { doc_ids: [US], record_ids: ['DK-DEMO-001', 'DK-DEMO-002'], include_dependent_claims: true, include_description: true, countries: ['US'] }),
    await ask('query_domain_evidences', {}),
    await ask('navigate_domain_wiki', {}),
    ...(await Promise.all([['structure', 'ST-DEMO-001'], ['status', undefined], ['source', 'FAM-DEMO']].map(([entry_type, slug]) => ask('navigate_domain_wiki', { entry_type, slug, countries: ['US', 'KR'] })))),
  ];
  it('客户查册只反映在灯号和原因上，不带出登记人、日期、登记簿、编号和备注', async () => {
    const before = await everything();
    expect(JSON.stringify(before)).not.toContain('客户查册');
    await customerCheck('WHITE');
    const [fto, detail, evidences, catalog, ...pages] = await everything();
    for (const x of [fto, detail, evidences, catalog, ...pages]) for (const secret of Object.values(SECRET)) expect(JSON.stringify(x)).not.toContain(secret);
    expect(fto).toMatchObject({ confirmed_expired: 1 });
    expect(JSON.stringify(fto)).not.toContain(US);
    const white = [{ countries: ['US'], light: 'WHITE', status: '客户查册失效' }];
    expect(detail.patents[0].legal_status).toEqual(white);
    for (const x of [evidences.cited_patents, ...pages.map((p) => p.patents)]) expect(x.find((p: any) => p.doc_id === US).legal_status).toEqual(white);
    // 页面正文由记录编译，仍写着原来的灯号，须写明不同之处
    for (const p of pages) expect(p.page.body_note).toContain('US9000001B2 在 US 为 WHITE：客户查册失效');
    expect(pages[0].structure.results.find((r: any) => r.doc_id === US)).toMatchObject({ light: 'WHITE', result: '已查册失效，没有比对' });
  });
  it('没有客户查册时，正文不加说明', async () => {
    expect((await ask('navigate_domain_wiki', { entry_type: 'status' })).page).toMatchObject({ body_note: null, body: expect.stringContaining('# 各国法律状态') });
  });
  it('本地停用的知识在四个工具里都查不到，引用它的页面正文不给出', async () => {
    expect((await request('rd_lead', 'PUT', 'knowledge/DK-DEMO-002/state', { enabled: false })).status).toBe(200);
    const all = await everything();
    for (const x of all) expect(JSON.stringify({ ...x, not_found: undefined, message: undefined })).not.toMatch(/销轴磨损后页板下垂/);
    expect(all[1]).toMatchObject({ not_found: ['DK-DEMO-002'], message: '没有记录：DK-DEMO-002' });
    expect(all[4].page).toMatchObject({ body: null, body_note: expect.stringContaining('没有返回') });
    expect(JSON.stringify([all[2], all[3], all[4], all[6]])).not.toContain('"DK-DEMO-002"');
  });
});

it('停用的知识后来从库里删掉，仍写着它的页面也不返回正文', async () => {
  expect((await request('rd_lead', 'PUT', 'knowledge/DK-DEMO-002/state', { enabled: false })).status).toBe(200);
  const [row] = await db.select().from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-002'));
  await db.delete(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-002'));
  try {
    const { page } = await ask('navigate_domain_wiki', { entry_type: 'structure', slug: 'ST-DEMO-001' });
    expect(page.body).toBeNull();
    expect(page.records).not.toContain('DK-DEMO-002');
  } finally {
    await db.insert(schema.designKnowledge).values(row!);
  }
});
it('每个查询都写明所查国家在库几件；没有指明国家的说明没有按国家查，列出全库', async () => {
  for (const [tool, args] of [['get_source_evidence_detail', { doc_ids: ['US1'] }], ['query_domain_evidences', {}], ['navigate_domain_wiki', {}]] as const) {
    expect((await ask(tool, { ...args, countries: ['BR'] })).scope, tool).toMatchObject({ note: expect.stringContaining('库里没有 BR 的专利'), countries: [{ country: 'BR', patents: 0, last_added_on: null }] });
    expect((await ask(tool, args)).scope, tool).toMatchObject({ note: expect.stringContaining('没有指明国家'), countries: expect.arrayContaining([expect.objectContaining({ country: 'US', patents: 1 })]) });
  }
});
it('外观设计写明类型', async () => {
  await db.update(schema.patentDocuments).set({ patentRightType: 'design' }).where(eq(schema.patentDocuments.docId, US));
  try {
    const { patents } = await ask('navigate_domain_wiki', { entry_type: 'source', slug: 'FAM-DEMO' });
    expect(patents.find((p: any) => p.doc_id === US).right_type).toBe('design');
    expect(await ask('fetch_jurisdiction_fto_set', { countries: ['US'] })).toMatchObject({ total: 0, designs_not_screened: 1 });
  } finally {
    await db.update(schema.patentDocuments).set({ patentRightType: 'invention' }).where(eq(schema.patentDocuments.docId, US));
  }
});

describe('查设计知识', () => {
  it('带来源、所引专利的法律状态、依据和提醒', async () => {
    const found = await ask('query_domain_evidences', { kinds: ['failure_mode'] });
    expect(found).toMatchObject({
      total: 1, next_offset: null,
      records: [{ record_id: 'DK-DEMO-002', symptoms: ['页板下垂'], sources: [{ source: 'US90000001#2', label: 'US9000001B2 权利要求 2' }], origin: '人工录入', caution: '采用前请结合实际工况确认', error_reported: false, error_reports: [] }],
      cited_patents: [{ doc_id: US, legal_status: [{ countries: ['US'], light: 'RED', status: '已授权有效' }] }],
    });
  });
  it('按数值范围、单位和子构型筛选', async () => {
    const ids = async (args: object) => (await ask('query_domain_evidences', args)).records.map((k: any) => k.record_id);
    expect(await ids({ metric_ranges: [{ metric: 'pin_clearance', unit: 'mm', max: 0.05 }] })).toEqual(['DK-DEMO-001']);
    expect(await ids({ metric_ranges: [{ metric: 'pin_clearance', unit: 'mm', min: 0.06 }] })).toEqual([]);
    expect(await ids({ metric_ranges: [{ metric: 'pin_clearance', unit: 'um' }] })).toEqual([]);
    expect(await ids({ kinds: ['failure_mode'], sub_architecture: 'butt_hinge' })).toEqual(['DK-DEMO-002']);
    // 没有限定子构型的一并返回，排在后面
    const both = await ask('query_domain_evidences', { sub_architecture: 'butt_hinge', kinds: ['failure_mode', 'baseline'] });
    expect(both.records).toMatchObject([{ record_id: 'DK-DEMO-002', sub_architectures: ['butt_hinge'] }, { record_id: 'DK-DEMO-001', sub_architectures: [] }]);
    expect(await refused('query_domain_evidences', { sub_architecture: 'butt' })).toBe('没有子构型 butt；可选：butt_hinge');
    expect(await refused('query_domain_evidences', { component_slot: 'pin_joint' })).toContain('component_slot');
  });
  it('一次给不完的，写明还有多少并能接着读', async () => {
    const [row] = await db.select().from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-001'));
    await db.insert(schema.designKnowledge).values(Array.from({ length: 60 }, (_, i) => ({ ...row!, recordId: `DK-MANY-${String(i).padStart(3, '0')}` })));
    try {
      const first = await ask('query_domain_evidences', { kinds: ['baseline'] });
      expect([first.total, first.records.length, first.next_offset]).toEqual([61, 50, 50]);
      const rest = await ask('query_domain_evidences', { kinds: ['baseline'], offset: 50 });
      expect([rest.records.length, rest.next_offset]).toEqual([11, null]);
    } finally {
      await db.execute(sql`delete from design_knowledge where record_id like 'DK-MANY-%'`);
    }
  });
  it.runIf(search)('能按文字和故障现象查，查不到写明没有记录', async () => {
    expect((await ask('query_domain_evidences', { query: '页板下垂' })).records.map((k: any) => k.record_id)).toEqual(['DK-DEMO-002']);
    expect(await ask('query_domain_evidences', { query: '不存在的词' })).toMatchObject({ total: 0, records: [], message: expect.stringContaining('没有记录') });
  });
});

describe('待处理的内容', () => {
  type Draft = Parameters<typeof holdConclusion>[2];
  const draft = (record: Partial<Draft['record']> = {}, more: Partial<Draft> = {}): Draft => ({
    quote: { text: 'The oil groove is 2 furlongs deep.', where: '说明书', language: 'en' }, ...more,
    record: { kind: 'mechanism', statement: '油槽越深越耐磨', conditions: '虚构示例', credibility: '虚构示例；由大模型提炼', sources: [`${US}#description`], ...record },
  });
  it('与已发布的分开返回，写明状态、原因、原文和各国的不同；没有已发布的，不说成没有记录', async () => {
    const id = await holdConclusion(db, '与韩国的原文不一致', draft({}, { versions: { source: `${US}#description`, others: [{ source: 'KR1020160000001#description', country: 'KR', language: 'ko', quotes: ['홈'], result: 'different', problem: '韩国写的是更浅' }] } }));
    const found = await ask('query_domain_evidences', { kinds: ['mechanism'] });
    expect(found).toMatchObject({ total: 0, records: [], pending_total: 1, next_offset: null, message: '没有已发布的记录，另有 1 条待处理，见 pending_records', cited_patents: [{ doc_id: US }] });
    expect(found.pending_records).toMatchObject([{
      pending_id: id, status: expect.stringContaining('待处理'), reason: '与韩国的原文不一致', statement: '油槽越深越耐磨', quote: { text: 'The oil groove is 2 furlongs deep.', where: '说明书' },
      sources: [{ label: 'US9000001B2 说明书' }], other_countries: [{ country: 'KR', result: 'different', quotes: ['홈'], difference: '韩国写的是更浅' }],
    }]);
    expect(found.pending_records[0]).not.toHaveProperty('record_id');
    // 读专利和页面时也能看到
    expect((await ask('get_source_evidence_detail', { doc_ids: [US] })).pending_records).toMatchObject([{ pending_id: id }]);
    for (const args of [{}, { entry_type: 'status' }, { entry_type: 'source', slug: 'FAM-DEMO' }]) expect((await ask('navigate_domain_wiki', args)).pending_total, JSON.stringify(args)).toBe(1);
    // 处理以后不再列出
    await db.update(collectionSchema.reviewItems).set({ action: 'dropped', handledBy: '示例', handledOn: '2026-12-23' });
    expect(await ask('query_domain_evidences', { kinds: ['mechanism'] })).toMatchObject({ pending_total: 0, pending_records: [], message: expect.stringContaining('没有记录') });
  });
  it('按种类、子构型和数值范围筛选；单位认不出、不能判断在不在范围内的照样列出', async () => {
    const only = (architecture: string) => ({ applies_to: { architectures: [architecture] } });
    const here = await holdConclusion(db, '单位 furlong 不在允许的单位表内', draft({ metric: 'groove_depth', value: 2, unit: 'furlong', ...only('butt_hinge') }));
    const known = await holdConclusion(db, '示例', draft({ metric: 'groove_depth', value: 2, unit: 'mm', ...only('other') }));
    const ids = async (args: object) => (await ask('query_domain_evidences', args)).pending_records.map((p: any) => p.pending_id);
    expect(await ids({})).toEqual([here, known]);
    expect(await ids({ kinds: ['baseline'] })).toEqual([]);
    expect(await ids({ sub_architecture: 'butt_hinge' })).toEqual([here]);
    expect(await ids({ metric_ranges: [{ metric: 'groove_depth', unit: 'mm', max: 1 }] })).toEqual([here]);
    expect(await ids({ metric_ranges: [{ metric: 'other', unit: 'mm' }] })).toEqual([]);
  });
  it('一次给不完的接着已发布的往后翻，不重复也不漏', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 60; i++) ids.push(await holdConclusion(db, '示例', draft({ statement: `示例 ${i}` })));
    const { total } = await ask('query_domain_evidences', {});
    const read: number[] = [];
    let published = 0;
    for (let offset: number | null = 0; offset !== null;) {
      const page: any = await ask('query_domain_evidences', { offset });
      expect(page.records.length + page.pending_records.length).toBeLessThanOrEqual(50);
      expect(page.pending_total).toBe(60);
      published += page.records.length;
      read.push(...page.pending_records.map((p: any) => p.pending_id));
      offset = page.next_offset;
    }
    expect([published, read]).toEqual([total, ids]);
  });
  it.runIf(search)('按文字查：结论和引文都算，须全部命中；要换掉已查到的那一条的一并列出', async () => {
    const id = await holdConclusion(db, '示例', draft());
    const change = await holdConclusion(db, '来源变了', draft({ statement: '示例', kind: 'failure_mode', required_measure: '示例' }, { replaces: 'DK-DEMO-002', quote: { text: '示例', where: '说明书' } }));
    const ids = async (query: string) => (await ask('query_domain_evidences', { query })).pending_records.map((p: any) => p.pending_id);
    expect(await ids('油槽')).toEqual([id]);
    expect(await ids('oil groove')).toEqual([id]);
    expect(await ids('油槽 不存在的词')).toEqual([]);
    expect(await ids('页板下垂')).toEqual([change]);
    expect((await ask('get_source_evidence_detail', { record_ids: ['DK-DEMO-002'] })).pending_records).toMatchObject([{ pending_id: change, related_records: ['DK-DEMO-002'] }]);
  });
  it('与本地停用的知识有关的不返回，原因里提到的也算；编号只是开头相同的不受影响', async () => {
    await holdConclusion(db, '来源变了', draft({}, { replaces: 'DK-DEMO-002' }));
    await holdConclusion(db, '可能与 DK-DEMO-002（已停用）说的是同一件事', draft());
    const other = await holdConclusion(db, '可能与 DK-DEMO-0021（已发布）说的是同一件事', draft());
    expect((await ask('query_domain_evidences', {})).pending_total).toBe(3);
    expect((await request('rd_lead', 'PUT', 'knowledge/DK-DEMO-002/state', { enabled: false })).status).toBe(200);
    expect((await ask('query_domain_evidences', {})).pending_records).toMatchObject([{ pending_id: other }]);
  });
  it('论文、标准和手册只给出处，不给原文；照抄了原文的连结论也不给', async () => {
    await db.insert(collectionSchema.uploadedFiles).values({ refId: 'REF-900', kind: 'handbook', title: '示例手册' });
    await holdConclusion(db, '示例', draft({ sources: ['REF-900#p3'], statement: '概括的说法' }));
    await holdConclusion(db, '照抄了原文，须用自己的话概括', draft({ sources: ['REF-900#p3'], statement: '整句原文', conditions: '整句条件' }));
    const found = await ask('query_domain_evidences', {});
    expect(found.pending_records).toMatchObject([{ statement: '概括的说法', quote: { text: null, where: '说明书' }, sources: [{ label: '示例手册 p3' }] }, { statement: expect.stringContaining('没有返回'), conditions: null }]);
    expect(JSON.stringify(found)).not.toMatch(/furlongs|整句/);
  });
  /** 存下从专利家族提炼的一条 */
  const extracted = async (statement: string, more: { recordId?: string; reviewItemId?: number; quotes?: { page: number; where: string; text: string }[] }) => {
    await db.insert(collectionSchema.knowledgeExtractions).values({ familyId: 'FAM-DEMO', docId: US }).onConflictDoNothing();
    await db.insert(collectionSchema.extractedConclusions).values({ familyId: 'FAM-DEMO', batch: 0, record: draft({ statement }).record, quotes: [], attempts: 1, basis: '示例', settled: true, ...more });
  };
  const uploaded = async () => (await db.insert(collectionSchema.uploadedFiles).values({ refId: 'REF-900', kind: 'handbook', title: '示例手册' }).returning())[0]!.id;
  const clear = async () => {
    await db.delete(collectionSchema.extractedConclusions);
    await db.delete(collectionSchema.knowledgeExtractions);
    await db.delete(collectionSchema.documentConclusions);
  };
  it('可能与另一条重复的写明编号，不带它的正文；那一条停用后不返回', async () => {
    try {
      const id = await holdConclusion(db, '可能与另一条结论重复，出自同一处原文：已发布的正文', draft());
      await extracted('已发布的正文', { recordId: 'DK-DEMO-002' });
      await extracted('油槽越深越耐磨', { reviewItemId: id });
      const unknown = await holdConclusion(db, '可能与另一条结论重复，出自同一处原文：找不到的正文', draft());
      const found = await ask('query_domain_evidences', {});
      expect(found.pending_records).toMatchObject([
        { pending_id: id, family_id: 'FAM-DEMO', reason: '可能与 DK-DEMO-002 重复，出自同一处原文', related_records: ['DK-DEMO-002'] },
        { pending_id: unknown, reason: '可能与另一条结论重复，出自同一处原文', related_records: [] },
      ]);
      expect(JSON.stringify(found)).not.toMatch(/已发布的正文|找不到的正文/);
      expect((await request('rd_lead', 'PUT', 'knowledge/DK-DEMO-002/state', { enabled: false })).status).toBe(200);
      expect((await ask('query_domain_evidences', {})).pending_records).toMatchObject([{ pending_id: unknown }]);
    } finally {
      await clear();
    }
  });
  it('出自手册的：原因只写类别，不带别的结论的正文；引文没有对上的和照抄的，指标也不给', async () => {
    try {
      const file = await uploaded();
      const sources = ['REF-900#p3'];
      const why = '数值 5 mm 不在引文里。相关的旧结论：在待处理里的一条，整句原文';
      await holdConclusion(db, why, draft({ sources, statement: '概括的说法' }, { replaces: 'DK-DEMO-001' }));
      const lost = await holdConclusion(db, '引文在第 3 页找不到，须逐字摘抄', draft({ sources: undefined, statement: '整句原文', conditions: '整句条件' }, { quote: { text: '整句引文', where: '没有核对上出处' } }));
      await db.insert(collectionSchema.documentConclusions).values({ uploadId: file, batch: 1, record: draft().record, quotes: [], attempts: 1, reviewItemId: lost, settled: true });
      await holdConclusion(db, '照抄了原文，须用自己的话概括', draft({ sources, statement: '整句', metric: '整句指标', value: 5, unit: 'mm' }));
      await holdConclusion(db, '原文是“整句意见”，结论说反了', draft({ sources, statement: '另一种说法' }));
      const found = await ask('query_domain_evidences', {});
      expect(found.pending_records).toMatchObject([
        { statement: '概括的说法', reason: expect.stringMatching(/^数值或单位没有核对上；与 DK-DEMO-001 有关/) },
        { statement: expect.stringContaining('没有返回'), reason: expect.stringContaining('引文没有核对上') },
        { statement: expect.stringContaining('没有返回'), metric: null, reason: expect.stringContaining('照抄了原文') },
        { statement: '另一种说法', reason: expect.stringContaining('没有通过复核') },
      ]);
      expect(JSON.stringify(found)).not.toContain('整句');
    } finally {
      await clear();
    }
  });
  it('专利的引文没有对上的：读该专利时仍能看到，只给出对上的引文', async () => {
    try {
      const missed = { page: 0, where: '没有核对上出处', text: 'Reworded by the model.' };
      const none = await holdConclusion(db, '引文在说明书里找不到，须逐字摘抄', draft({ sources: undefined }, { quote: { text: missed.text, where: missed.where } }));
      await extracted('油槽越深越耐磨', { reviewItemId: none, quotes: [missed] });
      const part = await holdConclusion(db, '引文在说明书里找不到，须逐字摘抄', draft({}, { quote: { text: `Real quote.\n……\n${missed.text}`, where: `说明书、${missed.where}` } }));
      await extracted('油槽越深越耐磨', { reviewItemId: part, quotes: [{ page: 1, where: 'description', text: 'Real quote.' }, missed] });
      const read = await ask('get_source_evidence_detail', { doc_ids: [US] });
      expect(read.pending_records).toMatchObject([{ pending_id: none, family_id: 'FAM-DEMO', statement: '油槽越深越耐磨', quote: null }, { pending_id: part, quote: { text: 'Real quote.', where: '说明书' } }]);
      expect(JSON.stringify(read)).not.toContain('Reworded');
      expect((await ask('navigate_domain_wiki', { entry_type: 'source', slug: 'FAM-DEMO' })).pending_total).toBe(2);
      expect((await ask('query_domain_evidences', { kinds: ['mechanism'] })).cited_patents).toMatchObject([{ doc_id: US }]);
    } finally {
      await clear();
    }
  });
  it('规避参考带上各国的比对结果；待处理内容所引的专利一并给出法律状态', async () => {
    await db.insert(collectionSchema.uploadedFiles).values({ refId: 'REF-900', kind: 'handbook', title: '示例手册' });
    const [before] = await db.select({ sources: schema.designKnowledge.sources }).from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-001'));
    await holdConclusion(db, '来源变了', draft({ kind: 'design_around', literal_check: '美国：缺少销轴' }, { replaces: 'DK-DEMO-001' }));
    await db.update(schema.designKnowledge).set({ sources: ['REF-900#p3'] }).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-001'));
    try {
      expect(await ask('get_source_evidence_detail', { record_ids: ['DK-DEMO-001'] })).toMatchObject({ pending_records: [{ literal_check: '美国：缺少销轴' }], cited_patents: [{ doc_id: US }] });
    } finally {
      await db.update(schema.designKnowledge).set(before!).where(eq(schema.designKnowledge.recordId, 'DK-DEMO-001'));
    }
  });
  it('专利写明哪些地方没有处理完', async () => {
    const of = async () => {
      const fto = (await ask('fetch_jurisdiction_fto_set', { countries: ['US'] })).families.flatMap((f: any) => f.patents).find((p: any) => p.doc_id === US).pending;
      expect((await ask('get_source_evidence_detail', { doc_ids: [US] })).patents[0].pending).toEqual(fto);
      return fto;
    };
    const mine = eq(schema.patentDocuments.docId, US);
    const claim = sql`${schema.patentClaims.docId} = ${US} and ${schema.patentClaims.claimNo} = 2`;
    const [before] = await db.select().from(schema.patentClaims).where(claim);
    const clean = await of();
    try {
      await db.update(schema.patentClaims).set({ kind: 'to_confirm' }).where(claim);
      expect(await of()).toEqual([expect.stringMatching(/^权利要求 2(、5)? 的类型待确认/)]);
      await db.update(schema.patentDocuments).set({ parseState: 'not_split', splitProblem: '示例原因', awaiting: 'US9000001B9' }).where(mine);
      expect(await of()).toEqual(expect.arrayContaining(['没有拆解成技术特征：示例原因', '有更新的文本 US9000001B9，还没有取到']));
    } finally {
      await db.update(schema.patentClaims).set({ kind: before!.kind }).where(claim);
      await db.update(schema.patentDocuments).set({ parseState: 'elements_done', splitProblem: null, awaiting: null }).where(mine);
    }
    expect(await of()).toEqual(clean);
  });
});

describe('按编号读原文', () => {
  it('公开号也能查；默认不列从属权利要求，但写明编号', async () => {
    const [patent] = (await ask('get_source_evidence_detail', { doc_ids: ['US9000001B2'], countries: ['US'] })).patents;
    expect(patent).toMatchObject({ doc_id: US, split: true, omitted_claims: [2], design_knowledge: ['DK-DEMO-001', 'DK-DEMO-002'] });
    expect(patent.claims[0]).toMatchObject({ claim_no: 1, kind: 'independent', elements: [{ id: 'US-C1-F1', terms: ['两片页板'] }, {}] });
    expect(patent).not.toHaveProperty('description');
    const all = (await ask('get_source_evidence_detail', { doc_ids: [US], include_dependent_claims: true })).patents[0];
    expect([all.claims.length, all.omitted_claims]).toEqual([5, []]);
  });
  it('等待重新拆解的，不给出原来的技术特征', async () => {
    await db.update(schema.patentDocuments).set({ parseState: 'not_split' }).where(eq(schema.patentDocuments.docId, US));
    try {
      const [patent] = (await ask('get_source_evidence_detail', { doc_ids: [US] })).patents;
      expect(patent.split).toBe(false);
      expect(patent.claims.every((c: any) => c.elements === null && c.text)).toBe(true);
    } finally {
      await db.update(schema.patentDocuments).set({ parseState: 'elements_done' }).where(eq(schema.patentDocuments.docId, US));
    }
  });
  it('说明书分段读完整', async () => {
    const [{ description }] = await db.select({ description: schema.patentDocuments.description }).from(schema.patentDocuments).where(eq(schema.patentDocuments.docId, US)) as [{ description: string }];
    const long = '说明'.repeat(15_000);
    await db.update(schema.patentDocuments).set({ description: long }).where(eq(schema.patentDocuments.docId, US));
    try {
      let read = '';
      for (let offset: number | null = 0; offset !== null;) {
        const part: { text: string; total_length: number; next_offset: number | null } = (await ask('get_source_evidence_detail', { doc_ids: [US], include_description: true, description_offset: offset })).patents[0].description;
        expect(part.total_length).toBe(long.length);
        read += part.text;
        offset = part.next_offset;
      }
      expect(read).toBe(long);
    } finally {
      await db.update(schema.patentDocuments).set({ description }).where(eq(schema.patentDocuments.docId, US));
    }
    expect(await refused('get_source_evidence_detail', { doc_ids: [US, 'KR1020900000002'], include_description: true })).toContain('一次只能填一件');
  });
  it('没有的编号明确写出，不填编号的报错', async () => {
    expect(await ask('get_source_evidence_detail', { doc_ids: ['US1'], record_ids: ['DK-NONE'] })).toMatchObject({ patents: [], records: [], not_found: ['US1', 'DK-NONE'], message: '没有记录：US1、DK-NONE' });
    expect(await refused('get_source_evidence_detail')).toContain('请填写 doc_ids 或 record_ids');
  });
});

describe('读目录和页面', () => {
  it('目录列出全部家族、结构方案、故障现象和各类设计知识的条数', async () => {
    const { catalog } = await ask('navigate_domain_wiki');
    expect(catalog).toMatchObject({ total_families: 1, next_offset: null, families: [{ family_id: 'FAM-DEMO' }], symptoms: ['页板下垂'] });
    expect(catalog.structures.map((x: any) => x.record_id)).toEqual(['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']);
    expect(catalog.knowledge).toEqual(expect.arrayContaining([{ kind: 'failure_mode', count: 1 }, { kind: 'baseline', count: 1 }]));
  });
  it('结构方案页的比对结果与门户一致', async () => {
    const countries = ['US', 'KR', 'CN'];
    const pages: any[] = [];
    for (const slug of ['ST-DEMO-001', 'ST-DEMO-002', 'ST-DEMO-003']) pages.push(await ask('navigate_domain_wiki', { entry_type: 'structure', slug, countries }));
    const portal: Api['structures'] = (await request('engineer', 'GET', `structures?countries=${countries.join(',')}`)).body;
    const names = { complete: '技术特征齐全', counsel: '代理人判断', depends: '看具体结构', missing: '缺少技术特征', see_text: '看原文' };
    expect(pages.flatMap(({ structure: x }) => x.results.flatMap((r: any) => r.countries.map((c: string) => [x.record_id, r.doc_id, c, r.light, r.status, r.result, r.not_compared.join()]))).sort())
      .toEqual(portal.structures.flatMap((x) => x.results.filter((r) => r.related).map((r) => [x.structure.recordId, r.docId, r.country, r.light, r.reason, r.comparison ? names[r.comparison.verdict] : '已查册失效，没有比对', r.comparison?.notCompared.join() ?? ''])).sort());
    // 引用其他主题和待确认的权利要求没有参与比对，须写明
    expect(pages[0].structure.results.find((r: any) => r.doc_id === US).not_compared).toEqual([4, 5]);
    await db.update(schema.designKnowledge).set({ equivalenceRisk: '示例：等同侵权风险' }).where(eq(schema.designKnowledge.recordId, 'ST-DEMO-001'));
    try {
      const again = await ask('navigate_domain_wiki', { entry_type: 'structure', slug: 'ST-DEMO-001', countries });
      expect(again.structure.results.find((r: any) => r.doc_id === US)).toMatchObject({ result: '代理人判断', note: '示例：等同侵权风险' });
    } finally {
      await db.update(schema.designKnowledge).set({ equivalenceRisk: null }).where(eq(schema.designKnowledge.recordId, 'ST-DEMO-001'));
    }
    expect(pages[0].page.records).toEqual(expect.arrayContaining([US, 'ST-DEMO-001', 'DK-DEMO-002']));
    // 没有指明国家的，只给页面
    expect(await ask('navigate_domain_wiki', { entry_type: 'structure', slug: 'ST-DEMO-001' })).not.toHaveProperty('structure');
  });
  it('参数不全或没有这一项的，说明原因', async () => {
    expect(await refused('navigate_domain_wiki', { entry_type: 'structure' })).toContain('请在 slug 填写结构方案的记录编号');
    expect(await refused('navigate_domain_wiki', { entry_type: 'source', slug: 'FAM-NONE' })).toContain('没有专利家族');
  });
});

describe('报错', () => {
  const WRONG = '间隙没有写明是单边还是双边';
  const send = (record_id: string, description = WRONG) => raw('report_error', { record_id, description });
  const saved = () => db.select().from(schema.errorReports).orderBy(schema.errorReports.id);
  const flags = async (id: string) => (await ask('get_source_evidence_detail', id === US ? { doc_ids: [id], countries: ['US'] } : { record_ids: [id], countries: ['US'] }))[id === US ? 'patents' : 'records'][0];
  afterEach(async () => { await db.delete(schema.errorReports); });

  it('报错人取自令牌的账号，写明令牌；知识不变，平台负责人在“处理报错”里看到', async () => {
    const before = await db.select().from(schema.libraryRecords).orderBy(schema.libraryRecords.kind, schema.libraryRecords.id);
    const result = await send('DK-DEMO-001', ` ${WRONG} `);
    const [row] = await saved();
    expect(result.structuredContent).toEqual({ report_id: row!.id, status: '待处理' });
    expect(row).toMatchObject({ targetId: 'DK-DEMO-001', targetType: 'knowledge', description: WRONG, reportedBy: '测试账号', reportedVia: '示例工具', reportedOn: '2026-12-23', status: 'open' });
    expect(await db.select().from(schema.libraryRecords).orderBy(schema.libraryRecords.kind, schema.libraryRecords.id)).toEqual(before);
    expect((await request('platform_lead', 'GET', 'reports/handling')).body.reports).toMatchObject([{ targetId: 'DK-DEMO-001', reportedVia: '示例工具' }]);
    expect(await lastCall()).toMatchObject({ tool: 'report_error', outcome: 'ok' });
  });
  it('没有处理完的，查到时带上说明，不带报错人；更正后还没有发布的也算，处理完就没有', async () => {
    for (const id of ['DK-DEMO-001', 'ST-DEMO-001', US]) {
      await send(id);
      const own = await flags(id);
      expect(own).toMatchObject({ error_reported: true, error_reports: [{ description: WRONG, reported_on: '2026-12-23' }] });
      expect(JSON.stringify(own)).not.toContain('测试账号');
    }
    const said = { error_reported: true, error_reports: [{ description: WRONG }] };
    const { families } = await ask('fetch_jurisdiction_fto_set', { countries: ['US'] });
    expect(families.flatMap((f: any) => f.patents).find((p: any) => p.doc_id === US)).toMatchObject(said);
    const page = await ask('navigate_domain_wiki', { entry_type: 'structure', slug: 'ST-DEMO-001', countries: ['US'] });
    expect(page.patents.find((p: any) => p.doc_id === US)).toMatchObject(said);
    expect(page.structure).toMatchObject(said);
    const { records } = await ask('navigate_domain_wiki', { entry_type: 'source', slug: 'FAM-DEMO' });
    expect(records.find((k: any) => k.record_id === 'DK-DEMO-001')).toMatchObject({ ...said, caution: '采用前请结合实际工况确认' });
    // 转去修改记录、内容还没有改的，错误还在
    await db.update(schema.errorReports).set({ status: 'transferred', resolutionNote: '示例', resolvedBy: '示例', resolvedOn: '2026-12-23' });
    for (const id of ['DK-DEMO-001', US]) expect(await flags(id)).toMatchObject(said);
    await db.update(schema.errorReports).set({ status: 'corrected_pending', resolutionNote: '示例', resolvedBy: '示例', resolvedOn: '2026-12-23' });
    expect(await flags('DK-DEMO-001')).toMatchObject({ error_reported: true });
    await db.update(schema.errorReports).set({ status: 'rejected' });
    expect(await flags('DK-DEMO-001')).toMatchObject({ error_reported: false, error_reports: [] });
  });
  it('同一个人重复提交同样的话只算一条；处理完以后可以再报', async () => {
    const ids = [];
    for (const text of [WRONG, WRONG, '另一处不对']) ids.push(((await send('DK-DEMO-001', text)).structuredContent as { report_id: number }).report_id);
    expect(ids[1]).toBe(ids[0]);
    expect(await saved()).toHaveLength(2);
    const twice = await Promise.all([1, 2, 3].map(() => send(US)));
    expect(new Set(twice.map((t) => (t.structuredContent as { report_id: number }).report_id)).size).toBe(1);
    await db.delete(schema.errorReports).where(eq(schema.errorReports.targetId, US));
    await db.update(schema.errorReports).set({ status: 'rejected', resolutionNote: '示例', resolvedBy: '示例', resolvedOn: '2026-12-23' });
    await send('DK-DEMO-001');
    expect(await saved()).toHaveLength(3);
  });
  it('没有这一条、已停用的、没写问题的都不收；存不了的字符去掉', async () => {
    await db.insert(schema.domainOverrides).values({ kind: 'knowledge_disabled', targetId: 'DK-DEMO-002', setBy: '示例', setOn: '2026-12-23' });
    for (const id of ['NONE', 'DK-DEMO-002']) expect(await refused('report_error', { record_id: id, description: WRONG })).toContain(`没有 ${id} 这条内容`);
    expect(await refused('report_error', { record_id: 'DK-DEMO-001', description: ' ' })).toBeTruthy();
    expect(await refused('report_error', { record_id: 'DK-DEMO-001', description: WRONG, reported_by: '别人' })).toBeTruthy();
    expect(await saved()).toEqual([]);
    expect((await send('DK-DEMO-001', '不\0对')).isError).toBeFalsy();
    expect(await saved()).toMatchObject([{ description: '不对' }]);
  });
  it('页面上不能试用，免得误报', async () => {
    expect((await request('engineer', 'POST', 'mcp/tools/report_error', { record_id: 'DK-DEMO-001', description: WRONG })).status).toBe(400);
    expect(await saved()).toEqual([]);
  });
});

it('页面上试查得到同样的内容，参数不对的说明原因，不计入记录', async () => {
  const input = { countries: ['US'] };
  const before = (await request('platform_lead', 'GET', 'mcp/calls')).body.total;
  expect((await request('engineer', 'POST', 'mcp/tools/fetch_jurisdiction_fto_set', input)).body.result).toEqual(await ask('fetch_jurisdiction_fto_set', input));
  expect((await request('engineer', 'POST', 'mcp/tools/fetch_jurisdiction_fto_set', { ...input, countries: [] })).status).toBe(400);
  expect((await request('engineer', 'POST', 'mcp/tools/save_candidate_scheme', {})).body.message).toBe('没有这个工具');
  expect((await request('platform_lead', 'GET', 'mcp/calls')).body.total).toBe(before + 1);
});
it('调用记录分页，新的在前，以前只能看到最近 200 条', async () => {
  const [last] = await db.select({ tokenId: schema.mcpCalls.tokenId }).from(schema.mcpCalls).limit(1);
  await db.insert(schema.mcpCalls).values(Array.from({ length: 205 }, (_, i) => ({ tokenId: last!.tokenId, tool: `示例 ${i}`, arguments: {}, outcome: 'ok' as const })));
  const read = async (page: number) => (await request('platform_lead', 'GET', `mcp/calls?page=${page}`)).body as Api['mcpCalls'];
  const first = await read(1);
  expect([first.rows.length, first.rows[0]!.tool]).toEqual([20, '示例 204']);
  const end = await read(999);
  expect(end.page).toBe(Math.ceil(first.total / 20));
  expect(end.rows.at(-1)!.id).toBe(Math.min(...(await db.select({ id: schema.mcpCalls.id }).from(schema.mcpCalls)).map((r) => r.id)));
});
it('没有采集用的表时也能用', async () => {
  const plain = buildApp({ db, today: () => '2026-12-23' });
  const r = await plain.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'navigate_domain_wiki', arguments: {} } } });
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('FAM-DEMO');
  await plain.close();
});
