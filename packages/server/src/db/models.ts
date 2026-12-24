import { createHash } from 'node:crypto';
import { type ModelCreate, type ModelSource, MODEL_STEP_NAME, MODEL_STEPS, type ModelStep, type ModelTrial, type ModelUpdate } from '@mech-design/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { callModel, fetchModelIds, type ModelTarget } from '../llm/call-model.ts';
import { seal, unseal } from '../llm/secret.ts';
import { type Db, UserError } from './client.ts';
import { modelSettings, modelSteps } from './collection-schema.ts';

type Row = typeof modelSettings.$inferSelect;
type Secret = string | undefined;

/** 密钥只说明有没有，不交给页面 */
const describe = ({ sealedKey, ...row }: Row, secret: Secret) =>
  ({ ...row, key: sealedKey === null ? 'none' as const : unseal(sealedKey, secret) === null ? 'unreadable' as const : 'saved' as const });

const changed = (name: string) => new UserError(`“${name}”已在别处改过，没有保存。请关闭后重新打开再改`);

/** 把数据库的约束换成能看懂的说明 */
async function explain<T>(work: Promise<T>, code: string, message: string): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (((e as Error).cause as { code?: string } | undefined)?.code === code) throw new UserError(message);
    throw e;
  }
}
const unique = <T>(work: Promise<T>, name: string) => explain(work, '23505', `已有名为“${name}”的大模型`);

export async function listModels(db: Db, secret: Secret) {
  const models = (await db.select().from(modelSettings).orderBy(asc(modelSettings.id))).map((m) => describe(m, secret));
  const chosen = new Map((await db.select().from(modelSteps)).map((s) => [s.step, s.modelId]));
  return { models, steps: Object.fromEntries(MODEL_STEPS.map((s) => [s, chosen.get(s) ?? null])) as Record<ModelStep, number | null> };
}

/** 测试通过的设置，只记摘要。重启后须重新测试 */
export type PassedTrials = Set<string>;
const digest = ({ api, url, model, key }: ModelTarget) => createHash('sha256').update(JSON.stringify([api, url, model, key])).digest('hex');
const requirePassed = (target: ModelTarget, passed: PassedTrials) => {
  if (!passed.has(digest(target))) throw new UserError('没有保存：请先测试，通过后再保存');
};

const find = async (db: Db, id: number) => (await db.select().from(modelSettings).where(eq(modelSettings.id, id)))[0] ?? null;

/** 没填密钥时用已保存的，但只发给原来的接口和地址 */
function keptKey(old: Row, { api, url }: Pick<ModelTarget, 'api' | 'url'>, secret: Secret): string | null {
  if (old.sealedKey === null) return null;
  if (old.url !== url || old.api !== api) throw new UserError('换了接口或地址，须重新填写密钥，免得把原来的发到新地址。新地址不用密钥的，请另外新增');
  return target(old, secret).key;
}
async function keyOf(db: Db, { id, key, ...place }: ModelSource, secret: Secret): Promise<string | null> {
  if (key || id === undefined) return key ?? null;
  const old = await find(db, id);
  if (!old) throw new UserError('没有这个大模型，可能已在别处删除，请刷新页面');
  return keptKey(old, place, secret);
}

export async function listModelIds(db: Db, { api, url, ...rest }: ModelSource, secret: Secret) {
  return fetchModelIds({ api, url, key: await keyOf(db, { api, url, ...rest }, secret) }, { timeout: 30_000 });
}

/** 保存前真正调用一次，通过才能保存 */
export async function tryModel(db: Db, { api, url, model, key, id }: ModelTrial, passed: PassedTrials, secret: Secret) {
  // 不能加密的存不进去，不必先花钱调用
  if (key) seal(key, secret);
  const tried = { api, url, model, key: await keyOf(db, { api, url, key, id }, secret) };
  // 重测没有通过时，以前的结果不再算数
  passed.delete(digest(tried));
  await ping(tried);
  passed.add(digest(tried));
  return {};
}

export async function createModel(db: Db, { settings, key }: ModelCreate, passed: PassedTrials, secret: Secret) {
  requirePassed({ ...settings, key: key ?? null }, passed);
  const [row] = await unique(db.insert(modelSettings).values({ ...settings, sealedKey: key ? seal(key, secret) : null }).returning(), settings.name);
  return describe(row!, secret);
}

/** 没有这个大模型时返回 null */
export async function updateModel(db: Db, id: number, { revision, settings, key }: ModelUpdate, passed: PassedTrials, secret: Secret) {
  const old = await find(db, id);
  if (!old) return null;
  if (old.revision !== revision) throw changed(old.name);
  // 只改名称的不用再测试
  if (key || old.api !== settings.api || old.url !== settings.url || old.model !== settings.model) {
    requirePassed({ ...settings, key: key ?? keptKey(old, settings, secret) }, passed);
  }
  const [row] = await unique(
    db.update(modelSettings).set({ ...settings, ...(key ? { sealedKey: seal(key, secret) } : {}), revision: sql`${modelSettings.revision} + 1` })
      .where(and(eq(modelSettings.id, id), eq(modelSettings.revision, revision))).returning(), settings.name);
  if (!row) throw changed(old.name);
  return describe(row, secret);
}

/** 用到它的步骤随之变为未设置 */
export async function deleteModel(db: Db, id: number, revision: number) {
  const [row] = await db.delete(modelSettings).where(and(eq(modelSettings.id, id), eq(modelSettings.revision, revision))).returning();
  if (row) return {};
  const old = await find(db, id);
  if (old) throw changed(old.name);
  return null;
}

export async function setStepModel(db: Db, step: ModelStep, modelId: number | null) {
  if (modelId === null) await db.delete(modelSteps).where(eq(modelSteps.step, step));
  else await explain(db.insert(modelSteps).values({ step, modelId }).onConflictDoUpdate({ target: modelSteps.step, set: { modelId } }), '23503', '没有这个大模型，可能已在别处删除，请刷新页面');
  return {};
}

function target({ name, api, url, model, sealedKey }: Row, secret: Secret): ModelTarget & { name: string } {
  const key = sealedKey === null ? null : unseal(sealedKey, secret);
  if (sealedKey !== null && key === null) throw new UserError(`“${name}”的密钥无法读取，请在“大模型”页重新填写`);
  return { name, api, url, model, key };
}

/** 处理步骤调用模型前必须经过这里：没有设置的停下并说明 */
export async function requireStepModel(db: Db, step: ModelStep, secret: Secret) {
  const [row] = await db.select({ model: modelSettings }).from(modelSteps).innerJoin(modelSettings, eq(modelSettings.id, modelSteps.modelId)).where(eq(modelSteps.step, step));
  if (!row) throw new UserError(`“${MODEL_STEP_NAME[step]}”还没有设置大模型，请在“大模型”页选择`);
  return target(row.model, secret);
}

const ping = (t: ModelTarget) => callModel(t, { prompt: '请只回复两个字：正常' }, { timeout: 120_000 });

/** 按已保存的设置真正调用一次 */
export async function testModel(db: Db, id: number, revision: number, secret: Secret) {
  const row = await find(db, id);
  if (!row) return null;
  if (row.revision !== revision) throw new UserError(`“${row.name}”已在别处改过，请刷新页面再测试`);
  await ping(target(row, secret));
  return {};
}
