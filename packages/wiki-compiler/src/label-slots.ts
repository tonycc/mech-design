// 品类增加部位以后，按新部位补标以前入库的家族。只判断还没有判断过的部位，原来标好的不动

import { type CallOptions, callModel, clearLabelFailure, type Db, ModelCallError, requireStepModel, saveLabelFailure, UserError } from '@mech-design/server';
import { withConfirmedKinds } from '@mech-design/shared';
import { tryChanges } from './build-library.ts';
import { loadGood, loadLibrary, writeRecords } from './commit-records.ts';
import { joinSlots } from './family-records.ts';
import type { Family, Library } from './library.ts';
import { change, type Changes } from './records.ts';
import { chooseSlots } from './split-claims.ts';
import { callErrorCounter } from './split-family.ts';
import { canLabel, checkedSlots, markChecked, uncheckedSlots } from './unchecked-slots.ts';

export interface LabelOptions {
  db: Db;
  root: string;
  /** 解开大模型密钥用的主密钥 */
  secret: string | undefined;
  call?: CallOptions | undefined;
  /** 由哪个任务写入 */
  jobId?: number;
  /** 写入记录以后调用 */
  onWrite: () => void;
  /** 一个家族处理完；problem 是没有标成的原因 */
  onResult: (title: string, found: string, problem?: string) => void;
}

/** 还没有按这个品类的全部部位标注过的家族 */
export const familiesToLabel = (library: Library, domain: string) => library.families.flatMap((family) => {
  const left = uncheckedSlots(library, family)[domain];
  return left ? [{ family, left }] : [];
});

/** 须占着抓取锁。每个家族标完就写入，再运行时只标其余的。返回写入了几个家族；中途停下时 error 是原因 */
export async function labelNewSlots(options: LabelOptions, alive: () => void, domain: string): Promise<{ done: number; error?: string }> {
  const progress: { done: number; error?: string } = { done: 0 };
  try {
    await labelEach(options, alive, domain, progress);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    progress.error = e.message;
  }
  return progress;
}

async function labelEach({ db, root, jobId, secret, call, onWrite, onResult }: LabelOptions, alive: () => void, domain: string, progress: { done: number; error?: string }): Promise<void> {
  const todo = familiesToLabel(await loadGood({ db, root }), domain).map((x) => x.family.record.family_id);
  if (!todo.length) return;
  // 只用到标注部位的模型，别的步骤没有设置也能补标
  const model = await requireStepModel(db, 'slots', secret);
  const errors = callErrorCounter();
  for (const id of todo) {
    const library = await loadGood({ db, root });
    const now = familiesToLabel(library, domain).find((x) => x.family.record.family_id === id);
    if (!now) continue;
    const { family, left } = now;
    const slots = library.vocabularies.get(domain)!.componentSlots;
    const answers = new Map<string, { slots: string[]; checked: string[] }>();
    const found = new Set<string>();
    let problem: string | undefined;
    let error: string | undefined;
    for (const patent of family.patents.filter(canLabel)) {
      const docId = patent.record.doc_id;
      const checked = checkedSlots(patent)[domain];
      // 家族中一件标出就够了，其余几件不再问
      const wanted = left.filter((s) => !found.has(s) && !checked?.includes(s));
      if (!wanted.length) continue;
      try {
        // 部位清单照样给全，免得只剩一个时一律选它；以前判断过的部位，这次的回答不采用
        const answer = await chooseSlots({
          title: family.record.title, text: withConfirmedKinds(patent.record, patent.text), words: { slots },
          ask: (_, request) => { alive(); return callModel(model, request, call); },
        });
        errors.reset();
        if (!answer.slots) { problem ??= answer.slotProblem; continue; }
        // 一次也没有判断过的，全部部位都算这次判断的
        const judged = checked?.length ? wanted : answer.slotsChecked!;
        const hits = judged.filter((s) => answer.slots!.includes(s));
        for (const s of hits) if (left.includes(s)) found.add(s);
        answers.set(docId, { slots: hits, checked: judged });
      } catch (e) {
        if (!(e instanceof ModelCallError)) throw e;
        problem ??= e.message;
        if (errors.stop(e)) { error = e.message; break; }
      }
    }
    if (answers.size) {
      const changes = changesOf(library, family, domain, answers, slots.map((s) => s.id));
      const errors = tryChanges(library, changes);
      // 只是这个家族写不进去，不耽误其余的
      if (errors.length) problem = `结果没有通过记录检查：${errors.map((e) => e.message).join('；')}`;
      else {
        await writeRecords({ db, root, alive }, library, changes, { action: '标注部位', jobId });
        onWrite();
        progress.done += 1;
      }
    }
    const missed = familiesToLabel(await loadLibrary({ db, root }), domain).find((x) => x.family.record.family_id === id)?.left ?? [];
    const names = (ids: string[]) => slots.filter((s) => ids.includes(s.id)).map((s) => s.name).join('、');
    const none = left.filter((s) => !found.has(s) && !missed.includes(s));
    const hit = [...found].filter((s) => !missed.includes(s));
    const text = [...(hit.length ? [names(hit)] : []), ...(none.length ? [`没有涉及${names(none)}`] : [])].join('；');
    if (missed.length) await saveLabelFailure(db, { domainId: domain, familyId: id, slots: missed, reason: problem ?? '没有标完' });
    else await clearLabelFailure(db, domain, id);
    onResult(family.record.title, text, missed.length ? (problem ?? '没有标完') : undefined);
    if (error) throw new UserError(error);
  }
}

function changesOf(library: Library, family: Family, domain: string, answers: Map<string, { slots: string[]; checked: string[] }>, all: string[]): Changes {
  const changes: Changes = new Map();
  for (const patent of family.patents) {
    const { record } = patent;
    const answer = answers.get(record.doc_id);
    if (!answer) continue;
    const marked = markChecked(patent, domain, answer.checked);
    const { slots_pending: pending, ...rest } = record;
    // 以前没有标完的，全部部位都判断过就不用再标
    const complete = domain === family.packageId && all.every((s) => marked.slots_checked?.[domain]?.includes(s));
    change(changes, library, { kind: 'patent', id: record.doc_id, domainId: family.packageId, content: {
      ...rest,
      ...(pending && !complete ? { slots_pending: true } : {}),
      domain_slots: answer.slots.length ? joinSlots(record.domain_slots, { [domain]: answer.slots }) : record.domain_slots,
      ...marked,
    } });
  }
  return changes;
}
