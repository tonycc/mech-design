// 给已入库的专利拆解技术特征，每件拆完就写入

import { callModel, type CallOptions, type Db, documentTermIds, ModelCallError, requireStepModel, UserError } from '@mech-design/server';
import { isSameModel, type PatentRecord, type PatentText, withConfirmedKinds } from '@mech-design/shared';
import { listErrors, tryChanges } from './build-library.ts';
import { loadGood, loadLibrary, withRecords, writeRecords } from './commit-records.ts';
import type { Family, Library, PatentFile } from './library.ts';
import { cleanNumber } from './patent-number.ts';
import { mergedId, mergedLibrary } from './merged-library.ts';
import { change, type Changes } from './records.ts';
import { addTerms, dropUnusedTerms } from './resolve-term.ts';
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
  /** 由哪个任务写入；命令行运行的没有 */
  jobId?: number;
  /** 写入记录以后调用 */
  onWrite?: () => void;
  /** 一件处理完；stored 表示结果已写入，problem 是没有通过或跳过的原因 */
  onResult?: (docId: string, stored: boolean, problem?: string) => void;
}
interface Unfinished { docId: string; problem: string }
export interface SplitResult {
  done: string[];
  failed: Unfinished[];
  /** 调用出错跳过的，下次再拆 */
  skipped: Unfinished[];
  /** error 是中途停下的原因，left 是因此没有处理的件 */
  left: string[];
  error?: string;
}

/** 等待拆解的：有权利要求原文，不是外观设计 */
export const isWaiting = ({ record, text }: { record: PatentRecord; text: PatentText | undefined }) =>
  record.parse_state === 'not_split' && record.patent_right_type !== 'design' && Boolean(text?.claims.length);

/** 两个步骤的模型都设置好才开始，免得花了钱才停下。alive 在每次调用前确认还占着锁 */
export async function modelAsk(db: Db, { secret, call }: SplitTools, alive: () => void): Promise<{ ask: Ask; sameModel: boolean }> {
  const models = { split: await requireStepModel(db, 'split', secret), review: await requireStepModel(db, 'review', secret) };
  return {
    ask: (step, request) => {
      alive();
      return callModel(models[step as keyof typeof models], request, call);
    },
    sameModel: isSameModel(models.split, models.review),
  };
}

/** 一个家族的技术特征用到的用语 */
export const usedTerms = ({ patents }: Pick<Family, 'patents'>): Set<string> => new Set(patents.flatMap((p) => p.record.independent_claims).flatMap((c) => c.elements).flatMap((e) => e.structure_terms));
/** 可用的用语。归并过的只给标准名称，其他名称写作同义叫法。own 是同一家族或同一份文档已经用到的；模型取名的零件只给这些，别处的不给 */
export function wordsFor(records: Library, own: Iterable<string>): Words {
  const all = records.vocabulary.structure_terms;
  const candidates = new Set(all.filter((t) => t.kind === '零件' && t.candidate).map((t) => t.id));
  const used = new Set([...own].map((id) => mergedId(records, id)));
  return {
    terms: mergedLibrary(records).vocabulary.structure_terms.filter((t) => !candidates.has(t.id) || used.has(t.id)),
    ids: new Set(all.map((t) => t.id)),
    names: new Map(all.map((t) => [t.id, t.name])),
  };
}
/** 每条用语附几国的原文、每段多长：够看出说的是哪个零件，又不使提示过长 */
const EXAMPLES = 2;
const EXAMPLE_LENGTH = 160;
/**
 * 同一家族已拆好的其他专利里，各条由模型取名的用语对应的原文。确认过的用语有自己的含义和范围，不靠原文例判断
 */
export function examplesFor(records: Library, { patents }: Pick<Family, 'patents'>, docId: string): NonNullable<Words['examples']> {
  const library = mergedLibrary(records);
  const candidates = new Set(library.vocabulary.structure_terms.filter((t) => t.candidate).map((t) => t.id));
  const examples = new Map<string, { country: string; quote: string }[]>();
  for (const { record } of patents) {
    // 等着重拆的，原来的拆解不可靠
    if (record.doc_id === docId || record.parse_state !== 'elements_done') continue;
    for (const e of record.independent_claims.flatMap((c) => c.elements)) {
      const quote = e.source_clause_quote.replace(/\s+/g, ' ').trim();
      for (const given of e.structure_terms) {
        const id = mergedId(records, given);
        const list = examples.get(id) ?? [];
        if (!candidates.has(id) || e.term_doubts?.some((d) => d.term === given) || list.length === EXAMPLES || list.some((x) => x.country === record.country)) continue;
        examples.set(id, [...list, { country: record.country, quote: quote.length > EXAMPLE_LENGTH ? `${quote.slice(0, EXAMPLE_LENGTH)}…` : quote }]);
      }
    }
  }
  return examples;
}

/** 写入一件的结果。写进去通不过检查的，改为没有通过；返回没有通过的原因 */
export async function storeOutcome(library: Library, docId: string, outcome: Outcome, sameModel: boolean, store: (changes: Changes) => Promise<void>, cited: string[] = []): Promise<string | undefined> {
  const family = library.families.find((f) => f.patents.some((p) => p.record.doc_id === docId));
  const patent = family?.patents.find((p) => p.record.doc_id === docId);
  if (!family || !patent) throw new UserError(`${docId} 的记录已经不在，没有写入`);
  const { record } = patent;
  const plan = ({ claims, problem, terms }: Outcome): Changes => {
    const changes: Changes = new Map();
    const { split_problem: oldProblem, ...stored } = record;
    // 拆成的换掉上一次的结果，核对也随之作废；没有拆成的，上一次的结果照旧保留
    const { elements_outdated: _old, same_model_review: _same, reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, ...fresh } = stored;
    const rest = claims ? fresh : stored;
    const kept = problem ?? (claims ? undefined : oldProblem);
    change(changes, library, { kind: 'patent', id: docId, content: {
      ...rest,
      ...(claims ? { parse_state: 'elements_done', independent_claims: claims, ...(sameModel ? { same_model_review: true } : {}) } : {}),
      ...(kept ? { split_problem: kept } : {}),
    } });
    if (terms.length) addTerms(library, changes, terms);
    if (claims) dropUnusedTerms(library, changes, record, claims, cited);
    return changes;
  };
  let changes = plan(outcome);
  let problem = outcome.problem;
  let errors = tryChanges(library, changes);
  if (errors.length && outcome.claims) {
    problem = `拆解结果没有通过记录检查：${errors.map((e) => e.message).join('；')}`;
    changes = plan({ ...outcome, claims: undefined, problem, terms: [] });
    errors = tryChanges(library, changes);
  }
  if (errors.length) throw new UserError(`${docId} 的结果有 ${errors.length} 处不合格，没有写入：\n${listErrors(errors)}`);
  if (changes.size) await store(changes);
  return problem;
}

/** 连续这么多件调用出错就停下。对方不接受内容的不计，否则排在前面的几件会一直挡住后面的 */
const MAX_CALL_ERRORS = 2;
export function callErrorCounter() {
  let n = 0;
  return { reset: () => { n = 0; }, stop: (e: ModelCallError) => !e.rejected && ++n >= MAX_CALL_ERRORS };
}

/**
 * 拆解还没拆的专利。only 为空时处理全部，否则只处理这些家族编号、专利编号或公开号；
 * again 为真时，以前没有通过的也重新拆。每件拆完就写入并生效，中途停下时前面的都已保留
 */
export async function splitWaiting(options: SplitOptions, only: string[] = [], again = false): Promise<SplitResult> {
  const stored = await loadLibrary(options);
  const known = new Set(stored.families.flatMap((f) => [f.record.family_id, ...f.patents.flatMap((p) => [p.record.doc_id, ...p.record.publications])]));
  const unknown = only.filter((x) => !known.has(x) && !known.has(cleanNumber(x) ?? x));
  if (unknown.length) throw new UserError(`库里没有 ${unknown.join('、')}`);
  // 没有要做的就不占用锁
  if (!waitingIn(stored, only, again).length) return { done: [], failed: [], skipped: [], left: [] };
  return withRecords(options.db, (alive) => splitHeld(options, alive, only, again));
}

const needsSplit = (p: PatentFile, again: boolean) => isWaiting(p) && (again || !p.record.split_problem);
/** 等着拆解的；only 里已经不在库里的不管 */
export function waitingIn(library: Library, only: string[], again: boolean) {
  const named = new Set(only.flatMap((x) => [x, cleanNumber(x) ?? x]));
  const matches = (f: Family, { record }: PatentFile) => !named.size || [f.record.family_id, record.doc_id, ...record.publications].some((x) => named.has(x));
  return library.families.flatMap((family) => family.patents.filter((p) => needsSplit(p, again) && matches(family, p)).map((patent) => ({ family, patent })));
}

/** 已经占着抓取锁时用 */
export async function splitHeld({ db, root, jobId, onWrite, onResult, ...tools }: SplitOptions, alive: () => void, only: string[], again = false): Promise<SplitResult> {
  const result: SplitResult = { done: [], failed: [], skipped: [], left: [] };
  const todo = waitingIn(await loadGood({ db, root }), only, again);
  if (!todo.length) return result;
  const ids = todo.map((t) => t.patent.record.doc_id);
  const errors = callErrorCounter();
  try {
    const { ask, sameModel } = await modelAsk(db, tools, alive);
    for (const { family, patent } of todo) {
      const { doc_id: docId } = patent.record;
      try {
        // 前面几件可能新增了用语
        const latest = await loadLibrary({ db, root });
        const relatives = latest.families.find((f) => f.record.family_id === family.record.family_id) ?? family;
        const outcome = await splitPatent({
          title: family.record.title, record: patent.record, text: withConfirmedKinds(patent.record, patent.text), ask, spoil: tools.spoil,
          words: { ...wordsFor(latest, usedTerms(relatives)), examples: examplesFor(latest, relatives, docId) },
          onStep: (message) => tools.onStep?.(docId, message),
        });
        let stored = false;
        const now = await loadLibrary({ db, root });
        const problem = await storeOutcome(now, docId, outcome, sameModel, async (changes) => {
          await writeRecords({ db, root, alive }, now, changes, { action: '拆解', jobId });
          stored = true;
          onWrite?.();
        }, await documentTermIds(db));
        if (problem) result.failed.push({ docId, problem });
        else result.done.push(docId);
        ids.shift();
        errors.reset();
        onResult?.(docId, stored, problem);
      } catch (e) {
        if (!(e instanceof ModelCallError)) throw e;
        result.skipped.push({ docId, problem: e.message });
        onResult?.(docId, false, e.message);
        ids.shift();
        if (errors.stop(e)) {
          result.error = e.message;
          result.left = ids;
          break;
        }
      }
    }
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    result.error = e.message;
    result.left = ids;
  }
  return result;
}
