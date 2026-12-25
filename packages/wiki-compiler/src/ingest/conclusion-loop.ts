// 逐件调用模型、复核并修改单条结论的过程。处理文档和从专利提炼设计知识共用；存在哪里、怎么问由调用方给出

import { callModel, type CallOptions, type Db, type DocumentConclusion, ModelAnswerError, ModelCallError, requireStepModel, UserError } from '@mech-design/server';
import type { LogLevel, ModelStep } from '@mech-design/shared';
import type { Ask } from '../split-claims.ts';
import { callErrorCounter } from '../split-family.ts';
import type { Checked } from './document-audit.ts';
import { ATTEMPTS } from './split-document.ts';

/** 一件也没有做成，就连着这么多件给不出能用的回答：多半是模型不合适，停下，免得一直花钱 */
const MAX_UNUSABLE = 3;
/** 同一件超时或对方出错这么多次，其他的又都做得成，就跳过它 */
const MAX_BROKEN = 3;

export async function modelsFor({ db, split: { secret, call }, alive }: { db: Db; split: { secret: string | undefined; call?: CallOptions }; alive: () => void }, steps: ModelStep[]) {
  const models = new Map<ModelStep, Awaited<ReturnType<typeof requireStepModel>>>();
  for (const step of steps) models.set(step, await requireStepModel(db, step, secret));
  const of = (step: ModelStep) => models.get(step)!;
  // 每次都是新的会话，复核看不到拆解时的对话
  const ask: Ask = (step, request) => {
    alive();
    return callModel(of(step), request, call);
  };
  return { ask, of };
}

export interface Work<T> {
  /** 做一件，做成就存下 */
  run: (item: T) => Promise<unknown>;
  /** 能不能分成两半再试 */
  halve: (item: T) => T[] | undefined;
  /** 以前没有做成过几次 */
  tries: (item: T) => number;
  countTry: (items: T[]) => Promise<unknown>;
  /** 始终处理不了的，写明原因、跳过 */
  giveUp: (item: T, why: string) => Promise<unknown>;
  /** 这一步以前做成过 */
  worked: boolean;
  /** 跳过这几件以后，还有没有能用的；没有就算整份没有做成 */
  usable: (worked: boolean) => boolean | Promise<boolean>;
  warn: (item: T, message: string) => void;
}
/**
 * 逐件调用模型。只是这一件处理不了的（对方不接受、拒绝回答、始终答得不能用），跳过它，其余照常；网络、密钥、额度这类问题每件都会遇到，停下。
 * 超时和对方出错分不清是哪一种：这次先停下，同一件出了 MAX_BROKEN 次、别的又做得成的才跳过。返回没有做的和原因
 */
export async function eachOf<T>(items: T[], work: Work<T>): Promise<{ left: T[]; failure: string }> {
  const queue = [...items];
  const errors = callErrorCounter();
  const first = !work.worked && items.every((x) => !work.tries(x));
  let { worked } = work;
  let failure = '';
  const doomed: { item: T; why: string }[] = [];
  const left: T[] = [];
  const again: T[] = [];
  while (queue.length) {
    const item = queue.shift()!;
    try {
      await work.run(item);
      worked = true;
      errors.reset();
      continue;
    } catch (e) {
      if (!(e instanceof ModelCallError || e instanceof ModelAnswerError)) throw e;
      failure = e.message;
      const own = e instanceof ModelAnswerError || e.rejected;
      const halves = own ? work.halve(item) : undefined;
      if (halves) {
        work.warn(item, `${e.message}。分开再试`);
        queue.unshift(...halves);
        continue;
      }
      work.warn(item, e.message);
      if (own || (e instanceof ModelCallError && e.broken && work.tries(item) + 1 >= MAX_BROKEN)) {
        doomed.push({ item, why: e.message });
        if (first && !worked && doomed.length >= MAX_UNUSABLE) break;
        continue;
      }
      left.push(item);
      if (e instanceof ModelCallError && e.broken) again.push(item);
      if (e instanceof ModelCallError && errors.stop(e)) break;
    }
  }
  const stopped = first && !worked && doomed.length >= MAX_UNUSABLE;
  if (doomed.length && (stopped || !(await work.usable(worked)))) {
    failure = `${doomed.at(-1)!.why}${stopped ? `。开头 ${doomed.length} 次都没有做成，请核对这一步所选的模型；再重试仍做不成的会跳过` : ''}`;
    left.unshift(...doomed.map((d) => d.item));
    again.push(...doomed.map((d) => d.item));
  } else {
    for (const { item, why } of doomed) await work.giveUp(item, why);
  }
  if (again.length) await work.countTry(again);
  return { left: [...left, ...queue], failure };
}

/** 存着等复核或发布的一条 */
export type StoredConclusion = Pick<DocumentConclusion, 'id' | 'pageNo' | 'batch' | 'record' | 'quotes' | 'language' | 'reason' | 'attempts' | 'objection' | 'reviewed' | 'sameModel' | 'tries' | 'settled'>;
export type ConclusionResult = Pick<StoredConclusion, 'pageNo' | 'batch' | 'record' | 'quotes' | 'language' | 'reason' | 'attempts' | 'objection'>;
/** 存下的样子。原文本身缺少的，或已经拆满次数的，不再改；其余等着改 */
export function toStore(c: Checked, attempts: number, batch: number): ConclusionResult {
  const problems = [...c.final, ...c.problems].join('；');
  const done = Boolean(c.final.length) || attempts >= ATTEMPTS;
  return { pageNo: c.quotes.find((q) => q.page)?.page ?? batch, batch, record: c.record, quotes: c.quotes, language: c.language, attempts, reason: problems && done ? problems : null, objection: problems && !done ? problems : null };
}

export interface ReviewWork<R extends StoredConclusion, G extends { rows: R[] }> {
  /** 全部结论；已经发布的和有了结论的由这里筛掉 */
  list: () => Promise<R[]>;
  /** 几条一起问 */
  group: (rows: R[]) => G[];
  name: (group: G) => string;
  /** 按意见改，返回每条改成了什么；没有给出修改的为空 */
  revise: (group: G) => Promise<Checked[][]>;
  /** 支持的为 null，不支持的为理由，漏答的为 undefined */
  judge: (group: G) => Promise<(string | null | undefined)[]>;
  replace: (changes: { old: R; next: ConclusionResult[] }[]) => Promise<unknown>;
  save: (changes: ({ id: number } & Partial<Pick<StoredConclusion, 'reviewed' | 'sameModel' | 'objection' | 'reason'>>)[]) => Promise<unknown>;
  countTry: (rows: R[]) => Promise<unknown>;
  log: (level: LogLevel, message: string) => void;
  progress: () => Promise<unknown>;
  sameModel: boolean;
}

/** 由模型判断原文是否支持每条结论。不支持的带着理由改，改后重新核对、复核；拆和改合计最多 ATTEMPTS 次。每批的结果都存下，重试时接着做 */
export async function reviewAll<R extends StoredConclusion, G extends { rows: R[] }>(work: ReviewWork<R, G>): Promise<void> {
  const { log, progress, sameModel } = work;
  const brief = (rows: { record: StoredConclusion['record'] }[], problems: string[]) => rows.map((r, i) => `${r.record.statement.slice(0, 40)}：${problems[i]}`).join('\n');
  const halve = ({ rows }: G) => (rows.length > 1 ? [rows.slice(0, Math.ceil(rows.length / 2)), rows.slice(Math.ceil(rows.length / 2))].map((half) => work.group(half)).flat() : undefined);
  const common = { halve, tries: (g: G) => Math.max(...g.rows.map((r) => r.tries)), countTry: (all: G[]) => work.countTry(all.flatMap((g) => g.rows)), warn: (g: G, message: string) => log('warn', `${work.name(g)}：${message}`) };
  let passed = 0;
  for (;;) {
    const rows = (await work.list()).filter((r) => !r.settled && !r.reason);
    const worked = rows.some((r) => r.reviewed);
    // 以前试过的，再不行就进入待处理，不再停下
    const usable = (now: boolean) => now || rows.some((r) => r.tries);

    const toRevise = rows.filter((r) => r.objection);
    if (toRevise.length) {
      const { left, failure } = await eachOf(work.group(toRevise), {
        ...common, worked, usable,
        run: async (g) => {
          let revised: Checked[][];
          let failed = '';
          try {
            revised = await work.revise(g);
          } catch (e) {
            // 答得不能用也算改过一次；太长的分开再改
            if (!(e instanceof ModelAnswerError) || (e.cut && g.rows.length > 1)) throw e;
            revised = g.rows.map(() => []);
            failed = e.message;
          }
          const changes = g.rows.map((r, i): { old: R; next: ConclusionResult[] } => {
            const attempts = r.attempts + 1;
            if (revised[i]!.length) return { old: r, next: revised[i]!.map((c) => toStore(c, attempts, r.batch)) };
            const { pageNo, batch, record, quotes, language, objection } = r;
            return { old: r, next: [{ pageNo, batch, record, quotes, language, attempts, reason: attempts >= ATTEMPTS ? objection : null, objection: attempts >= ATTEMPTS ? null : objection }] };
          });
          await work.replace(changes);
          await progress();
          const wrong = changes.flatMap((c) => c.next).filter((c) => c.reason ?? c.objection);
          log(wrong.length ? 'warn' : 'ok', `${work.name(g)}：按意见修改 ${g.rows.length} 条${failed ? `，回答不能用。${failed}` : ''}${wrong.length ? `，${wrong.length} 条仍没有通过核对。${brief(wrong, wrong.map((c) => (c.reason ?? c.objection)!))}` : ''}`);
        },
        giveUp: (g, why) => work.save(g.rows.map((r) => ({ id: r.id, objection: null, reason: `${r.objection}。没有改成：${why}` }))),
      });
      if (left.length) throw new UserError(`${left.reduce((n, g) => n + g.rows.length, 0)} 条结论没有改完：${failure}`);
      continue;
    }

    const waiting = rows.filter((r) => !r.reviewed);
    if (!waiting.length) break;
    const { left, failure } = await eachOf(work.group(waiting), {
      ...common, worked, usable,
      run: async (g) => {
        const said = await work.judge(g);
        await work.save(g.rows.map((r, i) => {
          const result = said[i];
          if (result === null) return { id: r.id, reviewed: true, sameModel };
          if (result === undefined) return { id: r.id, reason: '没有复核：模型没有给出这一条的结果' };
          const objection = `复核认为原文不支持：${result}`;
          return { id: r.id, sameModel, ...(r.attempts >= ATTEMPTS ? { reason: objection } : { objection }) };
        }));
        await progress();
        const against = g.rows.flatMap((r, i) => (typeof said[i] === 'string' ? [{ r, why: said[i] }] : []));
        const missed = said.filter((x) => x === undefined).length;
        passed += g.rows.length - against.length - missed;
        if (against.length) log('warn', `${work.name(g)}：${against.length} 条原文不支持。${brief(against.map((x) => x.r), against.map((x) => x.why))}`);
        if (missed) log('warn', `${work.name(g)}：${missed} 条没有给出复核结果，发布时进入待处理`);
      },
      giveUp: (g, why) => work.save(g.rows.map((r) => ({ id: r.id, reason: `没有复核：${why}` }))),
    });
    if (left.length) throw new UserError(`${left.reduce((n, g) => n + g.rows.length, 0)} 条结论没有复核完：${failure}`);
  }
  if (passed) log('ok', `${passed} 条通过复核${sameModel ? '，同模型复核' : ''}`);
}
