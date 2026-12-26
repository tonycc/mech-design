// 品类增加部位以后，按新部位补标以前入库的家族。只判断还没有判断过的部位，原来标好的不动

import { join } from 'node:path';
import { type CallOptions, callModel, clearLabelFailure, type Db, ModelCallError, requireStepModel, saveLabelFailure } from '@mech-design/server';
import { type PatentRecord, withConfirmedKinds } from '@mech-design/shared';
import { mustPass, writeRecords } from './commit-records.ts';
import { type Changes, joinSlots, readGood, rewrite } from './family-records.ts';
import { type Family, type Library, readLibrary } from './library.ts';
import { chooseSlots } from './split-claims.ts';
import { callErrorCounter } from './split-family.ts';
import { canLabel, uncheckedSlots } from './unchecked-slots.ts';

export interface LabelOptions {
  db: Db;
  root: string;
  /** 解开大模型密钥用的主密钥 */
  secret: string | undefined;
  call?: CallOptions | undefined;
  /** 即将改动 records/ 时调用，之后须发布 */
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
export async function labelNewSlots({ db, root, secret, call, onWrite, onResult }: LabelOptions, alive: () => void, domain: string): Promise<{ done: number; error?: string }> {
  const todo = familiesToLabel(readGood(root), domain).map((x) => x.family.record.family_id);
  let done = 0;
  if (!todo.length) return { done };
  // 只用到标注部位的模型，别的步骤没有设置也能补标
  const model = await requireStepModel(db, 'slots', secret);
  const errors = callErrorCounter();
  for (const id of todo) {
    const library = readGood(root);
    const now = familiesToLabel(library, domain).find((x) => x.family.record.family_id === id);
    if (!now) continue;
    const { family, left } = now;
    const slots = library.vocabularies.get(domain)!.componentSlots;
    const answers = new Map<string, { slots: string[]; checked: string[] }>();
    const found = new Set<string>();
    let problem: string | undefined;
    let error: string | undefined;
    for (const patent of family.patents.filter(canLabel)) {
      const { doc_id: docId, slots_checked: checked } = patent.record;
      // 家族中一件标出就够了，其余几件不再问
      const wanted = left.filter((s) => !found.has(s) && !checked?.[domain]?.includes(s));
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
        const judged = checked?.[domain]?.length ? wanted : answer.slotsChecked!;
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
      const changes = changesOf(root, family, domain, answers);
      mustPass(root, changes);
      await writeRecords({ db, root, alive: () => { alive(); onWrite(); } }, changes);
      done += 1;
    }
    const missed = familiesToLabel(readLibrary(root), domain).find((x) => x.family.record.family_id === id)?.left ?? [];
    const names = (ids: string[]) => slots.filter((s) => ids.includes(s.id)).map((s) => s.name).join('、');
    const none = left.filter((s) => !found.has(s) && !missed.includes(s));
    const text = [...(found.size ? [names([...found])] : []), ...(none.length ? [`没有涉及${names(none)}`] : [])].join('；');
    if (missed.length) await saveLabelFailure(db, { domainId: domain, familyId: id, slots: missed, reason: problem ?? '没有标完' });
    else await clearLabelFailure(db, domain, id);
    onResult(family.record.title, text, missed.length ? (problem ?? '没有标完') : undefined);
    if (error) return { done, error };
  }
  return { done };
}

function changesOf(root: string, family: Family, domain: string, answers: Map<string, { slots: string[]; checked: string[] }>): Changes {
  const changes: Changes = new Map();
  for (const { where, record } of family.patents) {
    const answer = answers.get(record.doc_id);
    if (!answer) continue;
    const next: PatentRecord = {
      ...record,
      domain_slots: answer.slots.length ? joinSlots(record.domain_slots, { [domain]: answer.slots }) : record.domain_slots,
      slots_checked: joinSlots(record.slots_checked ?? {}, { [domain]: answer.checked }),
    };
    changes.set(where, rewrite(join(root, where), record, next));
  }
  return changes;
}
