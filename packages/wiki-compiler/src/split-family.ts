// 给已入库的专利拆解要件，结果写回 records/

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { callModel, type CallOptions, type Db, requireStepModel, UserError, withFetchLock } from '@mech-design/server';
import { isSameModel, type PatentRecord, type PatentText, type StructureTerm } from '@mech-design/shared';
import { type Changes, joinSlots, readGood, rewrite, tryChanges, write } from './family-records.ts';
import { COMMON, type Family, type Library, type PatentFile, readLibrary } from './library.ts';
import { cleanNumber } from './patent-number.ts';
import { addTerms } from './resolve-term.ts';
import { type Ask, type Outcome, type Spoil, splitPatent, type Words } from './split-claims.ts';

export interface SplitTools {
  /** 解开大模型密钥用的主密钥 */
  secret: string | undefined;
  call?: CallOptions;
  spoil?: Spoil | undefined;
  onStep?: (docId: string, message: string) => void;
}
export interface SplitOptions extends SplitTools {
  db: Db;
  root: string;
  /** 即将改动 records/ 时调用，之后须发布 */
  onWrite?: () => void;
}
/** error 是中途停下的原因，left 是因此没有处理的件 */
export interface SplitResult { done: string[]; failed: { docId: string; problem: string }[]; left: string[]; error?: string }

/** 等待拆解的：有权利要求原文，不是外观设计 */
export const isWaiting = ({ record, text }: { record: PatentRecord; text: PatentText | undefined }) =>
  record.parse_state === 'not_split' && record.patent_right_type !== 'design' && Boolean(text?.claims.length);

/** 三个步骤的模型都设置好才开始，免得花了钱才停下。alive 在每次调用前确认还占着锁 */
export async function modelAsk(db: Db, { secret, call }: SplitTools, alive: () => void): Promise<{ ask: Ask; sameModel: boolean }> {
  const models = { split: await requireStepModel(db, 'split', secret), review: await requireStepModel(db, 'review', secret), slots: await requireStepModel(db, 'slots', secret) };
  return {
    ask: (step, request) => {
      alive();
      return callModel(models[step as keyof typeof models], request, call);
    },
    sameModel: isSameModel(models.split, models.review),
  };
}

/** 一个家族可用的部位和用语 */
export function wordsFor(library: Library, packageId: string, domains: string[]): Words {
  const scopes = [...new Set([COMMON, packageId, ...domains])];
  return {
    slots: library.vocabularies.get(packageId)?.componentSlots ?? [],
    terms: scopes.flatMap((s) => library.vocabularies.get(s)?.terms ?? []),
    ids: new Set([...library.vocabularies.values()].flatMap((v) => v.terms).map((t) => t.id)),
  };
}
const domainsOf = (family: Family) => family.patents.flatMap((p) => Object.keys(p.record.domain_slots));

/** 写入一件的结果。写进去通不过检查的，改为没有通过；返回没有通过的原因。pool 是同一批各件新增的候选用语：先处理的那件没写成时，它的用语别的件可能已在用 */
export function storeOutcome(root: string, docId: string, outcome: Outcome, sameModel: boolean, onWrite: () => void, pool: StructureTerm[] = outcome.terms): string | undefined {
  const library = readLibrary(root);
  const family = library.families.find((f) => f.patents.some((p) => p.record.doc_id === docId));
  const patent = family?.patents.find((p) => p.record.doc_id === docId);
  // 写入家族时可能已改为解析失败
  if (!family || !patent || !isWaiting(patent)) return '记录已经变化，没有写入';
  const { where, record } = patent;
  const { packageId } = family;
  // 共用的家族没有自己的用语表，候选用语记在它所属的第一个品类
  const owner = packageId === COMMON ? (domainsOf(family)[0] ?? COMMON) : packageId;
  const { ids } = wordsFor(library, packageId, []);
  const plan = ({ claims, problem, slots }: Omit<Outcome, 'terms'>): Changes => {
    const changes: Changes = new Map();
    const { split_problem: _, ...rest } = record;
    changes.set(where, rewrite(join(root, where), record, {
      ...rest,
      ...(claims ? { parse_state: 'elements_done', independent_claims: claims, ...(sameModel ? { same_model_review: true } : {}) } : { split_problem: problem }),
      domain_slots: slots.length ? joinSlots(record.domain_slots, { [packageId]: slots }) : record.domain_slots,
    }));
    const used = new Set(claims?.flatMap((c) => c.elements.flatMap((e) => e.structure_terms)));
    const terms = pool.filter((t) => used.has(t.id) && !ids.has(t.id));
    if (terms.length) addTerms(root, changes, owner, terms);
    return changes;
  };
  let changes = plan(outcome);
  let problem = outcome.problem;
  let errors = tryChanges(root, changes);
  if (errors.length && outcome.claims) {
    problem = `拆解结果没有通过记录检查：${errors.map((e) => e.message).join('；')}`;
    changes = plan({ problem, slots: outcome.slots });
    errors = tryChanges(root, changes);
  }
  if (errors.length) throw new UserError(`${docId} 的结果有 ${errors.length} 处不合格，没有写入：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
  if ([...changes].some(([file, content]) => content !== readFileSync(join(root, file), 'utf8'))) {
    onWrite();
    write(root, changes);
  }
  return problem;
}

/**
 * 拆解还没拆的专利。only 为空时处理全部，否则只处理这些家族编号、专利编号或公开号；
 * again 为真时，以前没有通过的也重新拆。每件拆完就写入，中途停下时前面的都已保留；调用方负责发布
 */
export async function splitWaiting({ db, root, onWrite, ...tools }: SplitOptions, only: string[] = [], again = false): Promise<SplitResult> {
  const named = new Set(only.flatMap((x) => [x, cleanNumber(x) ?? x]));
  const matches = (f: Family, { record }: PatentFile) => !named.size || [f.record.family_id, record.doc_id, ...record.publications].some((x) => named.has(x));
  const choose = (library: Library) => library.families.flatMap((family) => family.patents.filter((p) => isWaiting(p) && (again || !p.record.split_problem) && matches(family, p)).map((patent) => ({ family, patent })));
  const result: SplitResult = { done: [], failed: [], left: [] };
  const stored = readLibrary(root);
  const known = new Set(stored.families.flatMap((f) => [f.record.family_id, ...f.patents.flatMap((p) => [p.record.doc_id, ...p.record.publications])]));
  const unknown = only.filter((x) => !known.has(x) && !known.has(cleanNumber(x) ?? x));
  if (unknown.length) throw new UserError(`库里没有 ${unknown.join('、')}`);
  // 没有要做的就不占用锁
  if (!choose(stored).length) return result;
  return withFetchLock(db, async (alive) => {
    const todo = choose(readGood(root));
    const ids = todo.map((t) => t.patent.record.doc_id);
    try {
      const { ask, sameModel } = await modelAsk(db, tools, alive);
      for (const { family, patent } of todo) {
        const docId = patent.record.doc_id;
        const outcome = await splitPatent({
          title: family.record.title, ...patent, ask, spoil: tools.spoil,
          // 前面几件可能新增了候选用语
          words: wordsFor(readLibrary(root), family.packageId, domainsOf(family)),
          needSlots: !patent.record.domain_slots[family.packageId]?.length,
          onStep: (message) => tools.onStep?.(docId, message),
        });
        const problem = storeOutcome(root, docId, outcome, sameModel, () => { alive(); onWrite?.(); });
        if (problem) result.failed.push({ docId, problem });
        else result.done.push(docId);
        ids.shift();
      }
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      result.error = e.message;
      result.left = ids;
    }
    return result;
  });
}
