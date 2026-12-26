// 重新处理一份文件时，新的结论与以前的对照：说的是同一件事的不重复收录，人决定过的不动，没有人动过的换成新的。只算结果，不读写文件和数据库

import type { EarlierConclusion } from '@mech-design/server';
import { KnowledgeRecord } from '@mech-design/shared';
import type { Library } from '../library.ts';
import { auditConclusion, type AuditContext, type Checked, reclaim, toRecord } from './document-audit.ts';
import { measures } from './measures.ts';
import { BATCH_PAGES, keyOf, type Known, numbersOf, pairsOf, samePlace } from './split-document.ts';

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
export type Fresh = Pick<EarlierConclusion, 'id' | 'batch' | 'record' | 'quotes' | 'sameAs'>;

/** 给复核对照的，最相近的这么多条 */
const SHOWN = 30;
/** 没有数值的，用字这么接近才算同一件事；差一两个字的长句子也可能意思相反，所以定得高 */
const CLOSE = 0.8;
/** 引文没有对上原文的，与另一段引文有这么多字相同，算出自同一处 */
const CLOSE_QUOTE = 0.6;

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
  const content = closeness(record, row.record) >= 0.5 || (amounts(row.record, true).size > 0 && covers(record, row.record));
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
const amounts = (record: Content, units: boolean) => {
  const all = [...(record.value === undefined ? [] : [{ value: record.value, unit: record.unit ?? '1' }]), ...measures(textOf(record), { own: true })];
  return new Set(all.map(({ value, unit }) => (units ? `${value} ${unit}` : `${value}`)));
};
/** a 写到的数量包括了 b 的全部 */
function covers(a: Content, b: Content, units = true): boolean {
  const own = amounts(a, units);
  return [...amounts(b, units)].every((x) => own.has(x));
}
/** 数量相同；没有通过检查的往往错在单位，只比数 */
const equal = (a: Content, b: Content, units: boolean) => covers(a, b, units) && covers(b, a, units);
/** 旧的一条现在的内容和当初拆出的内容 */
const versionsOf = (e: Earlier) => [e.record, e.row.record];
/** 旧的一条写到的数量包括了新的 */
const holds = (e: Earlier, row: Pick<Fresh, 'record'>) => versionsOf(e).some((record) => covers(record, row.record, Boolean(e.entry)));

const isLocated = ({ quotes }: Pick<Fresh, 'quotes'>) => quotes.some((q) => q.page && !q.measure);
/** 引文没有对上原文的，不知道在哪一页，只知道在哪一批 */
const isAround = (old: Pick<Fresh, 'batch' | 'quotes'>, row: Pick<Fresh, 'batch' | 'quotes'>) => !(isLocated(old) && isLocated(row)) && Math.abs(old.batch - row.batch) < BATCH_PAGES;
const isNearby = (e: Earlier, row: Fresh) => samePlace(e.row, row) || isAround(e.row, row);
const alikeText = (a: string, b: string) => {
  const [x, y] = [pairsOf(a), pairsOf(b)];
  return [...x].filter((p) => y.has(p)).length / Math.max(1, Math.min(x.size, y.size)) >= CLOSE_QUOTE;
};
/**
 * 不靠复核，是不是同一件事：出自同一处、类型相同、数值相同；都没有数值的，用字还要很接近。
 * maybe 是拿不准：没有数值又用字不接近，或引文没有对上原文、只能比引文的用字
 */
function likeness(e: Earlier, row: Fresh, failed: boolean): 'same' | 'maybe' | undefined {
  if (!versionsOf(e).some((r) => r.kind === row.record.kind)) return undefined;
  const near = versionsOf(e).some((r) => closeness(r, row.record) >= CLOSE);
  const placed = samePlace(e.row, row);
  if (!placed && !(isAround(e.row, row) && (near || e.row.quotes.some((q) => row.quotes.some((o) => alikeText(q.text, o.text)))))) return undefined;
  const numbers = Boolean(amounts(row.record, false).size);
  if (!versionsOf(e).some((r) => equal(r, row.record, Boolean(e.entry) && !failed) || (!failed && numbersOf({ record: r }) === numbersOf(row)))) return undefined;
  if (!numbers && !near) return placed ? 'maybe' : undefined;
  return placed || failed ? 'same' : 'maybe';
}

/** 复核时一并给出的：引自同几页的以前的结论 */
const idOf = (e: Earlier) => `D${e.row.id}`;
export function knownOf(earlier: Earlier[], rows: Pick<Fresh, 'batch' | 'record' | 'quotes'>[]): Known['list'] {
  const pages = new Set(rows.flatMap((r) => r.quotes.map((q) => q.page)));
  return earlier.filter((e) => e.row.quotes.some((q) => q.page && pages.has(q.page)) || rows.some((r) => !isLocated(e.row) && isAround(e.row, r)))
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

type Published = Earlier & { entry: NonNullable<Earlier['entry']> };
export type Settlement =
  /** 以前没有的；没有通过检查的，另列进待处理 */
  | { as: 'new' }
  /** 与以前的相同，不计入 */
  | { as: 'repeated'; old: Earlier }
  /** 换掉没有人动过的一条，编号不变；closes 是说法相同、还在待处理里的，一并关闭 */
  | { as: 'replaces'; old: Published; closes?: Earlier }
  /** 以前等在待处理里的，这次通过了 */
  | { as: 'closes'; old: Earlier }
  /** 仍要等在待处理里，就地换成新的内容；没有通过检查的以检查的理由为准 */
  | { as: 'updates'; old: Earlier; reason?: string }
  /** 要由人决定；replaces 是修改时换掉的编号，old 是已有的那一条 */
  | { as: 'doubtful'; reason: string; replaces?: string; old: Earlier };

export const nameOf = (e: Earlier) => (e.entry ? ` ${e.entry.recordId} ` : e.row.dropped ? '不收录的一条' : e.state === 'open' ? '待处理的一条' : '已从记录里删掉的一条');
/** 意思相同是模型说的。自动换掉以前的内容，还须引自同一处、类型相同，原来单列的数值也没有变 */
const canReplace = ({ row, record }: Earlier, next: Fresh) => samePlace(row, next) && record.kind === next.record.kind && covers(next.record, record) && covers(record, next.record)
  && (record.value === undefined || (next.record.value === record.value && next.record.unit === record.unit && Boolean(next.record.metric)));

/**
 * 新结论各怎么办，通过检查的和没有通过的一起算。发现又有没有通过的，改标以后重新算一遍。
 * 每条先看复核指出的是哪一条，再看说法完全相同的，再看同一处、同类型、同数值的。
 * 一条旧结论只由一条新结论换掉、关闭或更新：说法完全相同的先占，然后是复核指出的，最后是按位置认出的；通过检查的在前。
 * 人决定过的不会被改动，再有几条与它相同都不计入
 */
export function settle(rows: { row: Fresh; failed: boolean }[], earlier: Earlier[]): Map<number, Settlement> {
  const outcomes = new Map<number, Settlement>();
  /** 旧结论由哪一条新的占用；exact 是说法完全相同 */
  const taken = new Map<Earlier, { row: Fresh; exact: boolean }>();
  const put = (row: Fresh, outcome: Settlement, exact = false) => {
    outcomes.set(row.id, outcome);
    if (outcome.as !== 'new' && outcome.as !== 'doubtful' && !taken.has(outcome.old)) taken.set(outcome.old, { row, exact });
  };
  const good = rows.flatMap((r) => (r.failed ? [] : [r.row]));
  const byKey = new Map<string, Earlier>();
  for (const e of earlier) for (const key of e.keys) if (e.state !== 'open') byKey.set(key, byKey.get(key) ?? e);
  const openTwin = (row: Fresh) => earlier.find((e) => e.state === 'open' && e.keys.has(keyOf(row)));
  const pointedBy = (row: Fresh) => earlier.find((e) => e.row.id === row.sameAs) ?? openTwin(row);

  const doubt = (row: Fresh, old: Earlier, reason: string, replaces?: string) => {
    // 同样的内容人已经决定过，或正等着决定
    const asked = earlier.find((e) => !e.entry && e !== old && (likeness(e, row, false) === 'same'
      || (replaces && e.row.replaces === replaces && e.record.kind === row.record.kind && amounts(row.record, true).size > 0 && equal(e.record, row.record, true))));
    put(row, asked ? { as: 'repeated', old: asked } : { as: 'doubtful', reason, old, ...(replaces ? { replaces } : {}) });
  };
  /** 与除 own 以外的哪一条分不清。已经发布的又得出一次时，同一批里的其他几条是另外的结论；前后两批给出的仍可能是同一条 */
  const suspect = (row: Fresh, own?: Earlier, strict = false): Earlier | undefined => earlier.find((e) => {
    const like = e === own ? undefined : likeness(e, row, false);
    if (!like) return false;
    const by = taken.get(e);
    if (strict && e.entry) return false;
    if (!e.entry) return !by && (like === 'maybe' || (own !== undefined && e.state !== 'open'));
    return !by || (like === 'same' && (own !== undefined || by.row.batch !== row.batch));
  });
  const unsure = (e: Earlier) => `可能与${nameOf(e)}重复，出自同一处原文：${e.record.statement}`;
  /** 等在待处理里的一条，这次通过了 */
  const fulfil = (row: Fresh, old: Earlier) => {
    const like = suspect(row, old);
    if (!like) put(row, { as: 'closes', old });
    // 它本来就在等人决定是不是重复，留着那一条
    else if (old.keys.has(keyOf(row)) || likeness(like, old.row, false) === 'same') put(row, { as: 'repeated', old });
    else put(row, { as: 'updates', old, reason: unsure(like) });
  };
  /** 只能按位置认的。strict 是复核已经指出它像哪一条已发布的，不再与别的已发布的比 */
  const place = (row: Fresh, strict: boolean) => {
    const same = earlier.filter((e) => !e.entry && likeness(e, row, false) === 'same').sort((a, b) => Number(a.state === 'open') - Number(b.state === 'open') || closeness(b.record, row.record) - closeness(a.record, row.record));
    for (const e of same) {
      const by = taken.get(e);
      if (e.state !== 'open' || e.row.replaces || (by && outcomes.get(by.row.id)!.as !== 'closes')) return put(row, { as: 'repeated', old: e });
      if (!by) return fulfil(row, e);
    }
    const like = suspect(row, undefined, strict);
    if (like) doubt(row, like, unsure(like));
    else put(row, { as: 'new' });
  };

  const rest: Fresh[] = [];
  for (const row of good) {
    const old = byKey.get(keyOf(row));
    if (old) put(row, { as: 'repeated', old }, true);
    else rest.push(row);
  }
  const replaces = (row: Fresh) => { const old = pointedBy(row); return Boolean(old && old.state === 'free' && canReplace(old, row)); };
  const unnamed: { row: Fresh; strict: boolean }[] = [];
  // 能换掉的先分，免得被内容少一些的占去
  for (const row of [...rest].sort((a, b) => Number(replaces(b)) - Number(replaces(a)))) {
    const old = pointedBy(row);
    if (!old) unnamed.push({ row, strict: false });
    else if (old.state === 'open') {
      const same = versionsOf(old).some((r) => equal(r, row.record, false));
      if (old.row.replaces) {
        if (same) put(row, { as: 'repeated', old });
        else doubt(row, old, `与${nameOf(old)}说的是同一件事，数值不同：${old.record.statement}`, old.row.replaces);
      } else if (taken.has(old)) {
        if (likeness(old, row, false) === 'same') doubt(row, old, unsure(old));
        else unnamed.push({ row, strict: false });
      } else if (same || isNearby(old, row)) fulfil(row, old);
      else doubt(row, old, `可能与${nameOf(old)}说的是同一件事，所引的原文、数值不同：${old.record.statement}`);
    } else if (!old.entry || old.state === 'kept') {
      if (holds(old, row)) put(row, { as: 'repeated', old });
      else doubt(row, old, `与${nameOf(old)}说的是同一件事，数值不同：${old.record.statement}`, old.entry?.recordId);
    } else {
      const { entry } = old;
      const by = taken.get(old);
      const held = holds(old, row);
      const sameKind = old.record.kind === row.record.kind;
      const near = samePlace(old.row, row);
      const differs = () => `可能与${nameOf(old)}说的是同一件事，${[...(sameKind ? [] : ['类型']), ...(near ? [] : ['所引的原文']), ...(held ? (sameKind && near ? ['内容'] : []) : ['数值'])].join('、')}不同：${old.record.statement}`;
      if (by && held) {
        // 原来的已经有了着落：说的仍是它的不再计入，有数值而对不上的交给人，其余是另外的一条
        if (likeness(old, row, false) === 'same') {
          if (by.exact) put(row, { as: 'repeated', old });
          else doubt(row, old, unsure(old));
        } else if (amounts(row.record, false).size) doubt(row, old, differs(), by.exact ? entry.recordId : undefined);
        else unnamed.push({ row, strict: true });
      } else if (!by && replaces(row)) {
        const closes = openTwin(row);
        put(row, { as: 'replaces', old: { ...old, entry }, ...(closes ? { closes } : {}) });
        taken.set(old, { row, exact: false });
        if (closes) taken.set(closes, { row, exact: false });
      } else if (!by && near && sameKind && held) put(row, { as: 'repeated', old });
      else doubt(row, old, differs(), !by || by.exact ? entry.recordId : undefined);
    }
  }
  for (const { row, strict } of unnamed) place(row, strict);

  // 没有通过检查的，不去占已经在问人的
  const asking = new Set([...outcomes.values()].flatMap((o) => (o.as === 'doubtful' ? [o.old] : [])));
  const isFree = (e: Earlier) => !taken.has(e) && !asking.has(e);
  /** 确实对应到旧的一条 */
  const keep = (row: Fresh, old: Earlier) => put(row, { as: old.state === 'open' && !old.row.replaces ? 'updates' : 'repeated', old });
  const bad = rows.flatMap((r) => (r.failed ? [r.row] : []));
  const later: Fresh[] = [];
  for (const row of bad) {
    const old = pointedBy(row) ?? byKey.get(keyOf(row));
    if (!old) later.push(row);
    else if (old.state === 'open' && old.row.replaces) put(row, equal(old.record, row.record, false) ? { as: 'repeated', old } : { as: 'new' });
    else if ((old.state !== 'open' && !old.entry) || isFree(old)) keep(row, old);
    else put(row, old.entry && likeness(old, row, true) === 'same' ? { as: 'repeated', old } : { as: 'new' });
  }
  for (const row of later) {
    const [old] = earlier.filter((e) => (isFree(e) || (e.state !== 'open' && !e.entry)) && likeness(e, row, true) === 'same').sort((a, b) => closeness(b.record, row.record) - closeness(a.record, row.record));
    if (old) keep(row, old);
    else put(row, { as: 'new' });
  }
  return outcomes;
}

/** 修改时就地换掉已有的一条：留着别处给它补充的来源、引文，和已有的部位、故障现象。old 是这份文件当初写进去的，其中的来源以新的为准 */
export function withKept(content: Content, base: KnowledgeRecord, old: Content): Content {
  const own = content.sources ?? [];
  const sources = base.sources.filter((s) => !own.includes(s) && !(old.sources ?? []).includes(s));
  const quotes = base.source_quotes?.filter((q) => sources.includes(q.source)) ?? [];
  const { applies_to: to, symptom_tags: tags = [], sub_architecture: sub } = base;
  const join = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
  return {
    ...content, sources: [...own, ...sources],
    ...(quotes.length ? { source_quotes: quotes, ...(base.source_basis ? { source_basis: base.source_basis } : {}) } : {}),
    ...(to ? { applies_to: { component_slots: join(content.applies_to?.component_slots, to.component_slots), architectures: join(content.applies_to?.architectures, to.architectures) } } : {}),
    // 故障现象只用于失效模式
    ...(content.kind === 'failure_mode' ? { symptom_tags: join(content.symptom_tags, tags) } : {}),
    ...(sub && !content.sub_architecture ? { sub_architecture: sub } : {}),
  };
}
