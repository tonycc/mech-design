import { type ModelCreate, MODEL_STEP_NAME, MODEL_STEPS, type ModelStep, type ModelUpdate } from '@mech-design/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { callModel, type ModelTarget } from '../llm/call-model.ts';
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

export async function createModel(db: Db, { settings, key }: ModelCreate, secret: Secret) {
  const [row] = await unique(db.insert(modelSettings).values({ ...settings, sealedKey: key ? seal(key, secret) : null }).returning(), settings.name);
  return describe(row!, secret);
}

const find = async (db: Db, id: number) => (await db.select().from(modelSettings).where(eq(modelSettings.id, id)))[0] ?? null;

/** 没有这个大模型时返回 null */
export async function updateModel(db: Db, id: number, { revision, settings, key }: ModelUpdate, secret: Secret) {
  const old = await find(db, id);
  if (!old) return null;
  if (old.revision !== revision) throw changed(old.name);
  if (!key && old.sealedKey !== null && (old.url !== settings.url || old.api !== settings.api)) {
    throw new UserError('换了接口或地址，须重新填写密钥，免得把原来的发到新地址。新地址不用密钥的，请另外新增');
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

/** 按已保存的设置真正调用一次 */
export async function testModel(db: Db, id: number, revision: number, secret: Secret) {
  const row = await find(db, id);
  if (!row) return null;
  if (row.revision !== revision) throw new UserError(`“${row.name}”已在别处改过，请刷新页面再测试`);
  await callModel(target(row, secret), { prompt: '请只回复两个字：正常' }, { timeout: 120_000 });
  return {};
}
