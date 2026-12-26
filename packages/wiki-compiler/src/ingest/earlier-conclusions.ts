// 重新处理一份文件时，新的结论与以前的对照：说的是同一件事的不重复收录，人决定过的不动，没有人动过的换成新的。只算结果，不读写文件和数据库

import type { EarlierConclusion } from '@mech-design/server';
import { KnowledgeRecord } from '@mech-design/shared';
import type { Library } from '../library.ts';
import { auditConclusion, type AuditContext, type Checked, reclaim, toRecord } from './document-audit.ts';
import { measures } from './measures.ts';
import { keyOf, type Known, numbersOf, pairsOf, samePlace } from './split-document.ts';

type Content = Checked['record'];
export interface Earlier {
  /** open 在待处理里、还没有人处理；free 已经发布、没有人动过；kept 是人决定过的：核对、审定、更正、改好收录、不收录、停用，或从记录里删掉 */
  state: 'open' | 'free' | 'kept';
  row: EarlierConclusion;
  /** 现在的内容，人改过的以改过的为准 */
  record: Content;
  /** 现在的和当初拆出的内容，用来认出说法完全相同的 */
  keys: Set<string>;
  /** 在记录里的编号和文件，没有发布或已经删掉的没有 */
  entry?: { recordId: string; where: string };
}
export type Fresh = Pick<EarlierConclusion, 'id' | 'record' | 'quotes' | 'sameAs'>;

/** 给复核对照的，最相近的这么多条 */
const SHOWN = 30;

/** 只比内容：核对和严重度由人填。校验值与各栏的先后有关，先按记录的格式排好 */
const plain = (record: KnowledgeRecord) => {
  const { reviewed_by: _by, reviewed_on: _on, reviewed_hash: _hash, severity: _s, ...content } = KnowledgeRecord.parse(record);
  return JSON.stringify(content);
};
/** 记录里的仍是程序写的样子 */
function untouched(record: KnowledgeRecord, row: EarlierConclusion, ctx: AuditContext): boolean {
  if (record.reviewed_by || record.reviewed_on || record.reviewed_hash || record.severity) return false;
  // 核对规则以后可能改过，与存下的或现在算出的相同都算
  return [() => row.record, () => auditConclusion(reclaim(row), ctx).record].some((content) => {
    const own = toRecord(record.record_id, content());
    return !('problem' in own) && plain(own) === plain(record);
  });
}

/** guarded 是另有待发布的改动、等人决定或已停用的编号；where 是这份文件的结论写在哪里 */
export function earlierOf(rows: EarlierConclusion[], library: Library, ctx: AuditContext, where: string, guarded: Set<string>): Earlier[] {
  const made = (state: Earlier['state'], row: EarlierConclusion, record: Content, entry?: Earlier['entry']): Earlier => ({ state, row, record, keys: new Set([keyOf(row), keyOf({ record })]), ...(entry ? { entry } : {}) });
  return rows.map((row) => {
    if (row.open) return made('open', row, row.record);
    const found = row.published ? library.knowledge.find((k) => k.record.record_id === row.published) : undefined;
    // 编号可能早已给了别的记录，不当作这一条
    const own = found && (row.edited || found.where === where || found.record.sources.some((s) => s.startsWith(`${ctx.refId}#`))) ? found : undefined;
    if (!own) return made('kept', row, row.record);
    const free = !row.edited && !guarded.has(own.record.record_id) && untouched(own.record, row, ctx);
    return made(free ? 'free' : 'kept', row, own.record, { recordId: own.record.record_id, where: own.where });
  });
}

const textOf = ({ statement, conditions, required_measure: measure }: Content) => [statement, conditions, measure].filter(Boolean).join('\n');
/** 用字有多接近，1 为最近 */
function closeness(a: Content, b: Content): number {
  const [x, y] = [pairsOf(a.statement), pairsOf(b.statement)];
  return [...x].filter((p) => y.has(p)).length / Math.max(1, Math.min(x.size, y.size));
}
const amounts = (record: Content, units: boolean) => {
  const all = [...(record.value === undefined ? [] : [{ value: record.value, unit: record.unit ?? '1' }]), ...measures(textOf(record), { own: true })];
  return new Set(all.map(({ value, unit }) => (units ? `${value} ${unit}` : `${value}`)));
};
/** a 写到的数量包括了 b 的全部 */
function covers(a: Content, b: Content, units = true): boolean {
  const own = amounts(a, units);
  return [...amounts(b, units)].every((x) => own.has(x));
}
/** 旧的一条写到的数量包括了新的；没有发布过的往往错在单位，只比数 */
const heldBy = (e: Earlier, row: Pick<Fresh, 'record'>) => covers(e.record, row.record, Boolean(e.entry));
/** 出自同一处原文，数值也相同，分不清是不是一回事 */
const isAlike = (e: Earlier, row: Pick<Fresh, 'record' | 'quotes'>) => samePlace(e.row, row) && (e.entry ? [e.record, e.row.record].some((record) => numbersOf({ record }) === numbersOf(row)) : heldBy(e, row) && covers(row.record, e.record, false));
/** 没有通过检查的那些，多半错在数值和单位，只比数，有一方包括另一方就算；一条有数、一条没有的不是一回事 */
const isNear = (e: Earlier, row: Pick<Fresh, 'record' | 'quotes'>) => samePlace(e.row, row) && Boolean(amounts(e.record, false).size) === Boolean(amounts(row.record, false).size)
  && (covers(e.record, row.record, false) || covers(row.record, e.record, false));

/** 复核时一并给出的：引自同几页的以前的结论 */
const idOf = (e: Earlier) => `D${e.row.id}`;
export function knownOf(earlier: Earlier[], rows: Pick<Fresh, 'record' | 'quotes'>[]): Known['list'] {
  const pages = new Set(rows.flatMap((r) => r.quotes.map((q) => q.page)));
  return earlier.filter((e) => e.row.quotes.some((q) => q.page && pages.has(q.page)))
    .map((e) => ({ e, near: Math.max(...rows.map((r) => Number(samePlace(e.row, r)) + closeness(e.record, r.record))) }))
    .sort((a, b) => b.near - a.near).slice(0, SHOWN)
    .map(({ e }) => ({ id: idOf(e), statement: `${e.record.statement}${e.record.conditions ? `（适用条件：${e.record.conditions}）` : ''}` }));
}
export const rowIdOf = (known: string) => Number(known.slice(1));

/** 与人决定过的或已经发布的说法完全相同：不用再复核，写入时不计入。等在待处理里的除外，这次也许能通过 */
export function twinsIn<T extends Fresh>(earlier: Earlier[], rows: T[]): Set<T> {
  const keys = new Set(earlier.flatMap((e) => (e.state === 'open' ? [] : [...e.keys])));
  return new Set(rows.filter((r) => keys.has(keyOf(r))));
}

export type Settlement =
  /** 以前没有的 */
  | { as: 'new' }
  /** 与以前的相同，不计入 */
  | { as: 'repeated'; old: Earlier }
  /** 换掉没有人动过的一条，编号不变 */
  | { as: 'replaces'; old: Earlier & { entry: NonNullable<Earlier['entry']> } }
  /** 以前等在待处理里的，这次通过了 */
  | { as: 'closes'; old: Earlier }
  /** 要由人决定；replaces 是修改时换掉的编号，old 是已有的那一条 */
  | { as: 'doubtful'; reason: string; replaces?: string; old: Earlier };

export const nameOf = (e: Earlier) => (e.entry ? ` ${e.entry.recordId} ` : e.row.dropped ? '不收录的一条' : e.state === 'open' ? '待处理的一条' : '已从记录里删掉的一条');
/** 意思相同是模型说的。自动换掉以前的内容，还须引自同一处、类型相同，原来单列的数值也没有变 */
const canReplace = ({ row, record }: Earlier, next: Fresh) => samePlace(row, next) && record.kind === next.record.kind && covers(next.record, record)
  && (record.value === undefined || (next.record.value === record.value && next.record.unit === record.unit && Boolean(next.record.metric)));

/** 通过检查的新结论各怎么办 */
export function settle(rows: Fresh[], earlier: Earlier[]): Map<number, Settlement> {
  const outcomes = new Map<number, Settlement>();
  /** 已经发布的里，这次又得出或换掉的，和这次通过了的待处理：同一处的其他新结论不是它，不再拿来比。不收录和删掉的一直要比 */
  const matched = new Set<Earlier>();
  /** 其中完全相同或已经换掉的：再有说是它的，算另外的一条 */
  const given = new Set<Earlier>();
  const match = (e: Earlier) => { if (e.entry) matched.add(e); };
  const rest: Fresh[] = [];
  const byKey = new Map<string, Earlier>();
  for (const e of earlier) for (const key of e.keys) if (e.state !== 'open') byKey.set(key, byKey.get(key) ?? e);
  for (const row of rows) {
    const old = byKey.get(keyOf(row));
    if (!old) rest.push(row);
    else {
      match(old);
      given.add(old);
      outcomes.set(row.id, { as: 'repeated', old });
    }
  }

  /** 人看过、没有收录或正等着决定的同一处 */
  const asked = (row: Fresh) => earlier.find((e) => !matched.has(e) && !e.entry && (e.state === 'open' || e.row.dropped) && e.row.record.kind === row.record.kind && isAlike(e, row));
  const doubt = (row: Fresh, like: Earlier, reason: string, replaces?: string) => {
    const old = like.entry && asked(row);
    outcomes.set(row.id, old ? { as: 'repeated', old } : { as: 'doubtful', reason, old: like, ...(replaces ? { replaces } : {}) });
  };
  const waiting: { row: Fresh; closes?: Earlier }[] = [];
  for (const row of rest) {
    const old = earlier.find((e) => e.row.id === row.sameAs) ?? earlier.find((e) => e.state === 'open' && e.keys.has(keyOf(row)));
    if (!old) waiting.push({ row });
    else if (old.state === 'open') {
      // 等人决定要不要换掉已有的，留着那一条
      if (old.row.replaces) outcomes.set(row.id, { as: 'repeated', old });
      else if (!matched.has(old) && covers(row.record, old.record, false)) {
        matched.add(old);
        waiting.push({ row, closes: old });
      } else waiting.push({ row });
    } else if (old.state === 'free' && old.entry) {
      // 旧的一条这次又得出了，或分成了几条
      const sameKind = old.record.kind === row.record.kind;
      const near = samePlace(old.row, row);
      if (given.has(old)) outcomes.set(row.id, { as: 'new' });
      else if (canReplace(old, row)) {
        given.add(old);
        match(old);
        outcomes.set(row.id, { as: 'replaces', old: { ...old, entry: old.entry } });
      } else if (near && sameKind && heldBy(old, row)) {
        match(old);
        outcomes.set(row.id, { as: 'repeated', old });
      } else doubt(row, old, `可能与${nameOf(old)}说的是同一件事，${[...(sameKind ? [] : ['类型']), ...(near ? [] : ['所引的原文']), ...(heldBy(old, row) ? [] : ['数值'])].join('、')}不同：${old.record.statement}`, old.entry.recordId);
    } else if (heldBy(old, row)) {
      match(old);
      outcomes.set(row.id, { as: 'repeated', old });
    } else doubt(row, old, `与${nameOf(old)}说的是同一件事，数值不同：${old.record.statement}`, old.entry?.recordId);
  }
  for (const { row, closes } of waiting) {
    const like = earlier.find((e) => e.state !== 'open' && !matched.has(e) && e.row.record.kind === row.record.kind && isAlike(e, row));
    if (!like) outcomes.set(row.id, closes ? { as: 'closes', old: closes } : { as: 'new' });
    else if (closes) outcomes.set(row.id, { as: 'repeated', old: closes });
    else doubt(row, like, `可能与${nameOf(like)}重复，出自同一处原文：${like.record.statement}`);
  }
  return outcomes;
}

/** 没有通过检查的新结论：以前已经有结果的不再提，还等在待处理里的换成新的内容，其余另列。taken 是这次已经换过的 */
export function settleFailed(row: Fresh, earlier: Earlier[], taken: Set<number>): { as: 'new' } | { as: 'repeated' | 'updates'; old: Earlier } {
  const key = keyOf(row);
  const [found] = earlier.filter((e) => !taken.has(e.row.id) && (e.keys.has(key) || e.row.id === row.sameAs || isNear(e, row)))
    .map((old) => ({ old, near: Number(old.keys.has(key)) + closeness(old.record, row.record) })).sort((a, b) => b.near - a.near);
  if (!found) return { as: 'new' };
  return { as: found.old.state === 'open' && !found.old.row.replaces ? 'updates' : 'repeated', old: found.old };
}
