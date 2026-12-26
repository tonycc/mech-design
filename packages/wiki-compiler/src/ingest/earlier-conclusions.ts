// 重新处理一份文件时，新的结论与以前的对照：完全相同的不重复收录，很确定的才自动换掉，其余交给人。只算结果，不读写文件和数据库

import type { EarlierConclusion } from '@mech-design/server';
import { KnowledgeRecord } from '@mech-design/shared';
import type { Library } from '../library.ts';
import { auditConclusion, type AuditContext, type Checked, reclaim, toRecord } from './document-audit.ts';
import { measures } from './measures.ts';
import { BATCH_PAGES, keyOf, type Known, pairsOf, samePlace } from './split-document.ts';

type Content = Checked['record'];
export interface Earlier {
  /** open 在待处理里、还没有人处理；free 已经发布、没有人动过；kept 是人决定过的：核对、审定、更正、改好收录、不收录、停用，或从记录里删掉 */
  state: 'open' | 'free' | 'kept';
  row: EarlierConclusion;
  /** 现在的内容，人改过的以改过的为准 */
  record: Content;
  /** 现在的和当初拆出的内容，用来认出完全相同的 */
  keys: Set<string>;
  /** 在记录里的编号和文件，没有发布或已经删掉的没有 */
  entry?: { recordId: string; where: string };
}
export type Fresh = Pick<EarlierConclusion, 'id' | 'batch' | 'record' | 'quotes' | 'sameAs'>;

/** 给复核对照的，最相近的这么多条 */
const SHOWN = 30;
/** 引文没有对上原文的，引文或结论有这么多字相同，算引自同一处 */
const CLOSE = 0.6;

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

/** 编号可能早已给了别的记录。在这份文件自己的记录里的，类型、出处、用字和数值有一样对得上就算；在别处的，类型、出处都要相同，用字或数值也要对得上 */
function isOwn({ where: at, record }: Library['knowledge'][number], row: EarlierConclusion, where: string): boolean {
  if (row.edited) return true;
  const kind = record.kind === row.record.kind;
  const source = (row.record.sources ?? []).some((s) => record.sources.includes(s));
  const content = closeness(record, row.record) >= 0.5 || (amounts(row.record).size > 0 && covers(record, row.record));
  return at === where ? kind || source || content : kind && source && content;
}

/** guarded 是另有待发布的改动、等人决定或已停用的编号；where 是这份文件的结论写在哪里 */
export function earlierOf(rows: EarlierConclusion[], library: Library, ctx: AuditContext, where: string, guarded: Set<string>): Earlier[] {
  const made = (state: Earlier['state'], row: EarlierConclusion, record: Content, entry?: Earlier['entry']): Earlier => ({ state, row, record, keys: new Set([keyOf(row), keyOf({ record })]), ...(entry ? { entry } : {}) });
  // 几条都记着同一个编号的，只有最像的一条是它的
  const owners = new Map<string, { row: EarlierConclusion; near: number }>();
  for (const row of rows) {
    const found = row.published ? library.knowledge.find((k) => k.record.record_id === row.published) : undefined;
    if (!found || !isOwn(found, row, where)) continue;
    const near = Number(row.edited) * 2 + closeness(found.record, row.record);
    if (near >= (owners.get(row.published!)?.near ?? 0)) owners.set(row.published!, { row, near });
  }
  return rows.map((row) => {
    if (row.open) return made('open', row, row.record);
    const own = owners.get(row.published ?? '')?.row === row ? library.knowledge.find((k) => k.record.record_id === row.published)! : undefined;
    if (!own) return made('kept', row, row.record);
    const free = !row.edited && !guarded.has(own.record.record_id) && untouched(own.record, row, ctx);
    return made(free ? 'free' : 'kept', row, own.record, { recordId: own.record.record_id, where: own.where });
  });
}

const textOf = ({ statement, conditions, required_measure: measure }: Content) => [statement, conditions, measure].filter(Boolean).join('\n');
/** 用字有多接近，1 为相同 */
function closeness(a: Pick<Content, 'statement'>, b: Pick<Content, 'statement'>): number {
  const [x, y] = [pairsOf(a.statement), pairsOf(b.statement)];
  return [...x].filter((p) => y.has(p)).length / Math.max(1, x.size, y.size);
}
/** 数值和结论、条件、措施里写到的全部数量，连同单位 */
const amounts = (record: Content) => new Set([
  ...(record.value === undefined ? [] : [{ value: record.value, unit: record.unit ?? '1' }]), ...measures(textOf(record), { own: true }),
].map(({ value, unit }) => `${value} ${unit}`));
/** a 写到的数量包括了 b 的全部 */
function covers(a: Content, b: Content): boolean {
  const own = amounts(a);
  return [...amounts(b)].every((x) => own.has(x));
}

type Placed = Pick<Fresh, 'batch' | 'record' | 'quotes'>;
const isLocated = ({ quotes }: Pick<Fresh, 'quotes'>) => quotes.some((q) => q.page && !q.measure);
/** 有一条的引文没有对上原文，不知道在哪一页，只知道所在的批次相邻 */
const isAround = (a: Placed, b: Placed) => !(isLocated(a) && isLocated(b)) && Math.abs(a.batch - b.batch) <= BATCH_PAGES;
const isAlike = (a: string, b: string) => {
  const [x, y] = [pairsOf(a), pairsOf(b)];
  return [...x].filter((p) => y.has(p)).length / Math.max(1, Math.min(x.size, y.size)) >= CLOSE;
};
/** 引自同一处原文；引文没有对上原文的，批次相邻且引文或结论用字接近 */
const isNear = (a: Placed, b: Placed) => samePlace(a, b)
  || (isAround(a, b) && (isAlike(a.record.statement, b.record.statement) || a.quotes.some((q) => b.quotes.some((o) => isAlike(q.text, o.text)))));

/** 复核时一并给出的：引自同几页的以前的结论 */
const idOf = (e: Earlier) => `D${e.row.id}`;
export function knownOf(earlier: Earlier[], rows: Placed[]): Known['list'] {
  const pages = new Set(rows.flatMap((r) => r.quotes.map((q) => q.page)));
  return earlier.filter((e) => e.row.quotes.some((q) => q.page && pages.has(q.page)) || rows.some((r) => !isLocated(e.row) && isAround(e.row, r)))
    .map((e) => ({ e, near: Math.max(...rows.map((r) => Number(samePlace(e.row, r)) + closeness(e.record, r.record))) }))
    .sort((a, b) => b.near - a.near).slice(0, SHOWN)
    .map(({ e }) => ({ id: idOf(e), statement: `${e.record.statement}${e.record.conditions ? `（适用条件：${e.record.conditions}）` : ''}` }));
}
export const rowIdOf = (known: string) => Number(known.slice(1));

/** 与以前的哪一条完全相同：不用再复核，也不收录 */
export function twinsIn<T extends Fresh>(earlier: Earlier[], rows: T[]): Set<T> {
  const keys = new Set(earlier.flatMap((e) => [...e.keys]));
  return new Set(rows.filter((r) => keys.has(keyOf(r))));
}

type Published = Earlier & { entry: NonNullable<Earlier['entry']> };
export type Settlement =
  /** 与以前的完全相同，不收录 */
  | { as: 'repeated' }
  /** 换掉没有人动过的一条，编号不变 */
  | { as: 'replaces'; old: Published }
  /** 可能与以前的是同一件事，由人决定；最相关的在前 */
  | { as: 'asks'; related: Earlier[] }
  /** 与以前的无关 */
  | { as: 'new' };

/** 很确定是同一件事、可以自动换掉的旧结论：复核指出、没有人动过，出处、类型、指标和全部数量都相同 */
const replaceable = (row: Fresh, earlier: Earlier[]) => earlier.find((e): e is Published => e.row.id === row.sameAs && e.state === 'free' && Boolean(e.entry) && samePlace(e.row, row)
  && e.record.kind === row.record.kind && e.record.metric === row.record.metric && e.record.value === row.record.value && e.record.unit === row.record.unit && covers(e.record, row.record) && covers(row.record, e.record));

/** 新结论各怎么办，与它们的先后无关。以前的除了自动换掉的，一律不动 */
export function settle(rows: { row: Fresh; failed: boolean }[], earlier: Earlier[]): Map<number, Settlement> {
  const keys = new Map(rows.map(({ row }) => [row, keyOf(row)]));
  const twins = twinsIn(earlier, rows.map((r) => r.row));
  // 与旧的完全相同的，这次引的可能是另一处，也算旧的那一条的出处
  const places = new Map(earlier.map((e) => [e, [e.row, ...[...twins].filter((t) => e.keys.has(keys.get(t)!))]]));
  const targets = new Map(rows.flatMap(({ row, failed }) => { const old = failed || twins.has(row) ? undefined : replaceable(row, earlier); return old ? [[row, old] as const] : []; }));
  // 原来的又得出一次，或有几条都能换掉它的，分不清该留哪一条
  const isOnly = (old: Earlier) => places.get(old)!.length === 1 && [...targets.values()].filter((x) => x === old).length === 1;
  return new Map(rows.map(({ row }): [number, Settlement] => {
    if (twins.has(row)) return [row.id, { as: 'repeated' }];
    const target = targets.get(row);
    if (target && isOnly(target)) return [row.id, { as: 'replaces', old: target }];
    const rank = (e: Earlier) => (e.row.id === row.sameAs ? 4 : 0) + (e.entry ? 2 : 0) + closeness(e.record, row.record);
    const related = earlier.filter((e) => e.row.id === row.sameAs || places.get(e)!.some((p) => isNear(p, row))).sort((a, b) => rank(b) - rank(a) || a.row.id - b.row.id);
    return [row.id, related.length ? { as: 'asks', related } : { as: 'new' }];
  }));
}

/** 理由里最多列这么多条 */
const LISTED = 3;
/** 进入待处理的理由。now 给出已发布的那一条现在的内容；problem 是没有通过检查的原因 */
export function reasonFor(related: Earlier[], now: (e: Published) => { record: Content; reviewed: boolean }, problem?: string): string {
  const shown = related.slice(0, LISTED).map((e) => {
    const { record, reviewed } = e.entry ? now(e as Published) : { record: e.record, reviewed: false };
    const name = e.entry ? `${e.entry.recordId}（${reviewed ? '已核对' : '已发布'}）` : e.state === 'open' ? '在待处理里的一条' : e.row.dropped ? '不收录的一条' : '已删掉的一条';
    return { name, text: `${record.statement}${record.conditions && !record.conditions.startsWith('UNKNOWN') ? `（适用条件：${record.conditions}）` : ''}` };
  });
  const more = related.length > LISTED ? `等 ${related.length} 条` : '';
  if (problem) return `${problem}。相关的旧结论：${shown.map((x) => `${x.name}，${x.text}`).join('；')}${more ? `；${more}` : ''}`;
  return `可能与 ${shown.map((x) => x.name).join('、')}${more}说的是同一件事：${shown.map((x) => x.text).join('；')}`;
}
