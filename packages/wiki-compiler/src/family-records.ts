// 把取到的家族合并进 records/。已有的要件、部位和查册结果不动，只补缺的

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { UserError } from '@mech-design/server';
import { claimsHash, countryName, OTHER_STATES, type PatentRecord, type PatentText, RECHECK, type RightRecord, withConfirmedKinds } from '@mech-design/shared';
import { parseDocument, stringify } from 'yaml';
import { checkLibrary } from './check.ts';
import type { Crawl, Member } from './crawler.ts';
import { type Family, type Issue, type Library, type PatentFile, readLibrary } from './library.ts';
import { foldName } from './wiki-files.ts';
import { chooseEffective, grantStateOf, hasGrant, isFilingOnly, notMember, rightTypeOf } from './patent-number.ts';
import { writeWhole } from './sources/page-fetcher.ts';
import { markChecked } from './unchecked-slots.ts';

export interface Target {
  packageId: string;
  family?: Family | undefined;
  familyId: string;
  slots: Record<string, string[]>;
  /** 逐件标注的部位：专利编号 → 品类、标出的和判断过的 */
  docSlots?: Map<string, { domain: string; slots: string[]; checked: string[] }>;
}
export type Changes = Map<string, string | null>;

/** 把记录写回原文件，没变的内容和注释都保留 */
export function rewrite(path: string, before: object | undefined, record: Record<string, unknown>): string {
  if (!before) return stringify(record, { lineWidth: 0 });
  const source = readFileSync(path, 'utf8');
  const doc = parseDocument(source);
  const old = before as Record<string, unknown>;
  // 与解析后的旧记录比，字段顺序和省略的默认值不算变化
  const changed = Object.keys(record).filter((key) => record[key] !== undefined && !isDeepStrictEqual(old[key], record[key]));
  const removed = Object.keys(old).filter((key) => old[key] !== undefined && record[key] === undefined);
  // 没有变化就原样返回，不重排格式
  if (!changed.length && !removed.length) return source;
  // 只改了几个简单字段时，就地替换，其余的排版和注释一个字也不动
  const simple = (v: unknown) => typeof v !== 'object' || (Array.isArray(v) && v.every((x) => typeof x !== 'object'));
  const spots = changed.map((key) => ({ value: record[key], range: (doc.get(key, true) as { range?: [number, number, number] } | undefined)?.range }));
  if (!removed.length && spots.every((s) => s.range && simple(s.value))) {
    const written = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v));
    return spots.sort((a, b) => b.range![0] - a.range![0]).reduce((out, { value, range }) => {
      const block = out.slice(range![0], range![1]);
      return out.slice(0, range![0]) + written(value) + (block.endsWith('\n') ? '\n' : '') + out.slice(range![1]);
    }, source);
  }
  for (const key of removed) doc.delete(key);
  for (const key of changed) doc.set(key, record[key]);
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

/** 记录本来就不合格时不往下做：反正写不进去 */
export function readGood(root: string): Library {
  const library = readLibrary(root);
  const errors = checkLibrary(library).filter((i) => i.level === 'error');
  if (errors.length) throw new UserError(`现有记录有 ${errors.length} 处不合格，请先改好：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
  return library;
}

const INACTIVE = /^(?:ceased|expired|withdrawn|abandoned|revoked|lapsed)/i;

/**
 * 只登记了申请、本来就没有公开文本的，再取也没有；以后公开了，由查找新成员带出。
 * 须读到过它自己的页面（page）才算：申请号可能是从别的页面得知的，页面没取到时仍要重试
 */
const lacksText = (effective: string, page: string | undefined): boolean =>
  // 不单独成件的（如以前收入的澳大利亚临时申请）不管读没读到页面，都不用再取
  isFilingOnly(effective) && (page !== undefined || notMember(effective) !== undefined);

/** 公开源状态只作参考；程序从不写白灯 */
export function rightsOf(m: Member, on: string): RightRecord[] {
  const status = m.facts?.status;
  const granted = grantStateOf(m.effective) === 'granted';
  const given = m.outcome === 'not_fetched' ? (lacksText(m.effective, m.page?.rawFile) ? '只登记了申请，没有公开文本' : '没有取到') : status ? `公开源标为 ${status}` : '公开源没有给出法律状态';
  const country = m.effective.slice(0, 2);
  const inactive = INACTIVE.test(status ?? '');
  // 是否授权都不知道的，不能写成审查中
  const pending = grantStateOf(m.effective) === 'published_only' && /^(?:active|pending)$/i.test(status ?? '');
  if (country === 'EP') {
    // 总状态不等于各生效国的状态
    return [{
      countries: [OTHER_STATES], public_source_status: pending ? 'PENDING' : inactive && !granted ? 'INACTIVE_REPORTED' : 'UNKNOWN',
      official_register_verified: false, status_light: 'YELLOW', note: `${given}（${on}）${granted ? '，各生效国须逐国查' : ''}`,
    }];
  }
  const active = granted && /^active$/i.test(status ?? '');
  const expiry = m.facts?.expiration;
  return [{
    countries: [country], public_source_status: active ? 'GRANTED_ACTIVE' : pending ? 'PENDING' : inactive ? 'INACTIVE_REPORTED' : 'UNKNOWN',
    official_register_verified: false, status_light: active ? 'RED' : 'YELLOW',
    ...(expiry && /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? { est_expiry: expiry } : {}), note: `${given}（${on}）`,
  }];
}

/** 由全文得出的条数和各类编号，类型以人确认的为准 */
export function countClaims(text: PatentText | undefined, record: Pick<PatentRecord, 'confirmed_claim_kinds'>) {
  const claims = text ? withConfirmedKinds(record, text).claims : [];
  const numbers = (kind: string) => claims.filter((c) => c.kind === kind).map((c) => c.claim_no);
  return {
    total_claims_count: claims.filter((c) => c.kind !== 'deleted').length,
    independent_claim_numbers: numbers('independent'),
    cross_reference_claim_numbers: numbers('cross_reference'),
    to_confirm_claim_numbers: numbers('to_confirm'),
  };
}

/** 换了文本或重新解析后，仍然有效的人工确认；原文变了的失效，重新列入待处理 */
function keptKinds(old: PatentRecord | undefined, text: PatentText | undefined): Pick<PatentRecord, 'confirmed_claim_kinds'> {
  const hash = text && claimsHash(text.claims);
  const kept = old?.confirmed_claim_kinds?.filter((c) => c.hash === hash);
  return kept?.length ? { confirmed_claim_kinds: kept } : {};
}

const WAITING = '还没有换用';

/** 须重新查册的国家：刚知道已经授权时查过的，和以前作废后还没有重新查的 */
const dueCountries = (rights: RightRecord[], firstGrant: boolean) =>
  rights.filter((r) => (r.official_register_verified ? firstGrant : r.note?.endsWith(RECHECK))).flatMap((r) => r.countries);

/** 只给这几国写上须重新查册；它们归在 OTHERS 里的，拆成单独一条 */
function markRecheck(rights: RightRecord[], due: string[]): RightRecord[] {
  const named = new Set(rights.flatMap((r) => r.countries));
  return rights.flatMap((right) => {
    const own = due.filter((c) => right.countries.includes(c) || (right.countries.includes(OTHER_STATES) && !named.has(c)));
    if (!own.length) return [right];
    const rest = right.countries.filter((c) => !own.includes(c));
    const note = !right.note ? RECHECK : right.note.endsWith(RECHECK) ? right.note : `${right.note}，${RECHECK}`;
    return [{ ...right, countries: own, note }, ...(rest.length ? [{ ...right, countries: rest }] : [])];
  });
}

function recordOf(m: Member, relations: PatentRecord['relations'], target: Target, old: PatentRecord | undefined, on: string, firstGrant: boolean): PatentRecord {
  const base = target.packageId === 'common' ? 'common/' : `domains/${target.packageId}/`;
  const raw = m.page?.rawFile;
  const confirmed = keptKinds(old, m.text);
  const verified = old?.rights.some((r) => r.official_register_verified);
  const outdated = verified && firstGrant;
  const fresh = rightsOf(m, on);
  const kept = old && (old.effective_publication === m.effective && old.parse_state !== 'not_fetched' || (verified && !outdated)) ? old.rights.map((r) => (r.note?.includes(WAITING) ? { ...r, public_source_status: fresh[0]!.public_source_status, note: fresh[0]!.note } : r)) : undefined;
  return {
    doc_id: m.docId,
    family_id: target.familyId,
    country: m.effective.slice(0, 2),
    patent_right_type: rightTypeOf(m.effective),
    publications: [...new Set([...(old?.publications ?? []), ...m.publications])],
    effective_publication: m.effective,
    text_language: m.language,
    parse_state: m.outcome === 'not_fetched' || m.outcome === 'failed' ? m.outcome : 'not_split',
    grant_state: grantStateOf(m.effective),
    relations: relations === 'UNKNOWN' ? (old?.relations ?? 'UNKNOWN') : relations,
    domain_slots: old?.domain_slots ?? {},
    source_url: m.url ?? `https://patents.google.com/patent/${m.effective}`,
    ...(raw && (m.outcome !== 'not_fetched' || lacksText(m.effective, raw)) ? { raw_file: raw.startsWith(base) ? raw.slice(base.length) : raw } : {}),
    ...(old?.evidence_anchors ? { evidence_anchors: old.evidence_anchors } : {}),
    rights: kept ?? fresh,
    ...countClaims(m.text, confirmed),
    ...confirmed,
    independent_claims: [],
    ...(old?.scope_vs_us ? { scope_vs_us: old.scope_vs_us } : {}),
  };
}

const TITLE_FIRST = ['CN', 'TW', 'US', 'EP'];
/** 家族名称取中文原文，没有的取英文 */
export const byTitle = (members: Member[]) =>
  [...members].filter((m) => m.facts?.title).sort((a, b) => rank(a) - rank(b));
const rank = (m: Member) => (TITLE_FIRST.indexOf(m.docId.slice(0, 2)) + 5) % 5;

export const isUsable = (outcome: Member['outcome']) => outcome === 'complete' || outcome === 'no_description';

/** 这一件还缺哪个文本，不缺时为 undefined。重试哪些、何时算取全，都以它为准 */
export function awaited(record: PatentRecord, text: PatentText | undefined): string | undefined {
  const best = chooseEffective(record.publications);
  if (lacksText(best, record.raw_file)) return undefined;
  const lacking = record.parse_state === 'not_fetched' || record.parse_state === 'failed' || text?.description_incomplete;
  return lacking || best !== record.effective_publication ? best : undefined;
}

export interface Plan {
  records: Map<string, { record: PatentRecord; text: PatentText | undefined }>;
  changes: Changes;
  notes: string[];
  /** 查到的成员写在哪个记录里 */
  files: Map<Member, string>;
  /** 不再缺的公开号，和还缺的文本 */
  settled: { done: string[]; missing: { publication: string; reason: string; transient: boolean }[] };
}

export const joinSlots = (...all: PatentRecord['domain_slots'][]): PatentRecord['domain_slots'] => {
  const joined: PatentRecord['domain_slots'] = {};
  for (const slots of all) for (const [domain, list] of Object.entries(slots)) joined[domain] = [...new Set([...(joined[domain] ?? []), ...list])];
  return joined;
};

/** 设计知识引用了哪些专利的哪一条权利要求或说明书：专利编号 → 位置 → 知识编号 */
type Citations = Map<string, Map<string, string[]>>;
function citationsIn(library: Library): Citations {
  const cited: Citations = new Map();
  // 程序提炼的会随来源重新提炼，不用为它留着旧文本
  for (const { record } of library.knowledge) {
    for (const source of record.sources.filter((s) => !record.source_basis?.comparison && !record.source_basis?.texts?.[s])) {
      const [id = '', anchor = ''] = source.split('#');
      const places = cited.get(id) ?? new Map<string, string[]>();
      cited.set(id, places.set(anchor, [...(places.get(anchor) ?? []), record.record_id]));
    }
  }
  return cited;
}

/** 算出要改哪些文件；partial 表示这次只查了一部分成员，不更新核对日期 */
export function planFamily(root: string, crawl: Crawl, target: Target, on: string, partial: boolean, cited: Citations = new Map()): Plan {
  const { family } = target;
  const dir = family?.where ?? join(target.packageId === 'common' ? 'common' : join('domains', target.packageId), 'records/patents', target.familyId);
  const changes: Changes = new Map();
  const notes: string[] = [];
  const files: Plan['files'] = new Map();
  const settled: Plan['settled'] = { done: [], missing: [] };
  const renamed = new Map<string, string>();
  /** 本来就没有公开文本的，不算没取全 */
  const textless = new Set<Member>();
  const put = (name: string, content: string | null) => {
    const path = join(dir, name);
    if (content === null ? existsSync(join(root, path)) : !existsSync(join(root, path)) || readFileSync(join(root, path), 'utf8') !== content) changes.set(path, content);
  };
  // 查不到申请号时暂用公开号作编号，查到后更换；正式编号可能已被其他记录引用，不更换
  const temporary = (id: string, publications: string[]) => publications.includes(id);
  const visited = new Set(crawl.members.map((m) => m.docId));
  /** 库里对应的记录。同一申请先前可能因为都没取到而分成几条临时的，取到后并入 current；foreign 是公开号重叠的另一件，不能并 */
  const oldOf = (m: Member): { current: PatentFile | undefined; others: PatentFile[]; foreign: PatentFile[] } => {
    const all = family?.patents.filter((p) => p.record.doc_id === m.docId || p.record.publications.some((x) => m.publications.includes(x))) ?? [];
    const formal = (p: PatentFile) => !temporary(p.record.doc_id, p.record.publications);
    const order = (p: PatentFile) => (p.record.doc_id === m.docId ? 0 : formal(p) ? 1 : 2);
    const current = all.filter((p) => p.record.doc_id === m.docId || !formal(p) || !visited.has(p.record.doc_id)).sort((a, b) => order(a) - order(b))[0];
    const rest = all.filter((p) => p !== current);
    return { current, others: rest.filter((p) => !formal(p)), foreign: rest.filter(formal) };
  };

  const records = new Map<string, { record: PatentRecord; text: PatentText | undefined; from: string }>();
  for (const m of crawl.members) {
    const { current, others, foreign } = oldOf(m);
    const old = current && {
      ...current.record,
      publications: [...new Set([current, ...others].flatMap((p) => p.record.publications))],
      domain_slots: joinSlots(...[current, ...others].map((p) => p.record.domain_slots)),
    };
    const oldText = current?.text;
    const docId = old && (!temporary(old.doc_id, old.publications) || temporary(m.docId, m.publications)) ? old.doc_id : m.docId;
    if (old && docId !== m.docId && !temporary(m.docId, m.publications)) notes.push(`${docId}：公开源写的申请号是 ${m.docId}，与库里不同，没有更换`);
    for (const id of [m.docId, ...(old ? [old.doc_id] : []), ...others.map((p) => p.record.doc_id)]) if (id !== docId) renamed.set(id, docId);

    for (const p of foreign) notes.push(`${docId} 的页面还列出了 ${p.record.publications.filter((x) => m.publications.includes(x)).join('、')}，它属于 ${p.record.doc_id}，没有合并`);
    const theirs = new Set(foreign.flatMap((p) => p.record.publications));
    const publications = [...new Set([...(old?.publications ?? []), ...m.publications.filter((p) => !theirs.has(p) || p === m.effective)])];
    /** 刚知道已经授权：库里的查册都是授权以前的。以前就知道的，那时已经作废过，留下的是之后查的 */
    const firstGrant = Boolean(current) && !hasGrant(current!.record.publications) && hasGrant(publications);
    const best = chooseEffective(publications);
    const got = m.effective === best && isUsable(m.outcome);
    const had = old && (old.parse_state === 'elements_done' || old.parse_state === 'not_split');
    const same = had && old.effective_publication === best;
    const fills = got && oldText?.description_incomplete && m.outcome === 'complete';
    const relations = crawl.relations.get(m.docId) ?? 'UNKNOWN';
    // 换了文本后，设计知识引用的权利要求或说明书可能就没有了
    const next = got ? m.text : undefined;
    const lost = [...((had && cited.get(old.doc_id)) || [])].filter(([anchor]) => (anchor === 'description' ? !next?.description : !next?.claims.some((c) => String(c.claim_no) === anchor && c.kind !== 'deleted')));
    const blocked = got && (!same || fills) && lost.length ? `设计知识 ${[...new Set(lost.flatMap(([, ids]) => ids))].join('、')} 引用了 ${lost.map(([anchor]) => `${docId}#${anchor}`).join('、')}，${best} 里没有；请先改引用` : undefined;
    // 更新的文本没取到或不能换时，先留着授权文本、拆好的要件和被引用的原文
    const holds = had && !same && (blocked || (!got && (grantStateOf(old.effective_publication) === 'granted' || old.independent_claims.length > 0 || lost.length > 0)));
    let record: PatentRecord;
    let text: PatentText | undefined;
    if ((same && !fills) || holds || (had && blocked)) {
      // 已有可用原文，不重写；只补文本清单和母案关系
      record = { ...old, publications, relations: old.relations === 'UNKNOWN' ? relations : old.relations };
      text = oldText;
      if (blocked) notes.push(`${docId} 暂时保留原来的文本：${blocked}`);
      if (holds) {
        if (!blocked) notes.push(`${docId} 有更新的 ${best}，这次没有取到，暂时保留 ${old.effective_publication}${old.independent_claims.length ? '和拆好的要件' : ''}`);
        // 留下的是公开文本，不能再显示审查中
        if (grantStateOf(best) === 'granted' && old.grant_state !== 'granted') {
          record.rights = old.rights.map((r) => (r.note?.includes(best) || (r.official_register_verified && !firstGrant) ? r : { countries: r.countries, public_source_status: 'UNKNOWN', official_register_verified: false, status_light: 'YELLOW', ...(r.est_expiry ? { est_expiry: r.est_expiry } : {}), note: `已有授权文本 ${best}，${WAITING}（${on}）` }));
        }
      }
    } else {
      const member: Member = m.effective === best ? { ...m, docId } : { ...m, docId, effective: best, outcome: 'not_fetched', text: undefined, page: undefined, url: undefined };
      record = recordOf(member, relations, target, old, on, firstGrant);
      text = member.text && { ...member.text, doc_id: docId };
      const unchanged = same && text && JSON.stringify(text.claims) === JSON.stringify(oldText?.claims);
      // 只补说明书时，拆好的要件仍然有效
      if (unchanged) record = { ...record, parse_state: old.parse_state, independent_claims: old.independent_claims, ...(old.split_problem ? { split_problem: old.split_problem } : {}), ...(old.same_model_review ? { same_model_review: old.same_model_review } : {}), ...(old.elements_outdated ? { elements_outdated: old.elements_outdated } : {}), ...(old.reviewed_by ? { reviewed_by: old.reviewed_by } : {}), ...(old.reviewed_on ? { reviewed_on: old.reviewed_on } : {}), ...(old.reviewed_hash ? { reviewed_hash: old.reviewed_hash } : {}), ...(old.slots_pending ? { slots_pending: old.slots_pending } : {}), ...(old.slots_checked ? { slots_checked: old.slots_checked, slots_checked_claims: old.slots_checked_claims } : {}), ...(old.dependent_claims_warning ? { dependent_claims_warning: old.dependent_claims_warning } : {}) };
      else if (old?.independent_claims.length) notes.push(`${docId} 换成了 ${best}，原来拆解的要件作废，须重新拆解`);
    }
    const due = old ? dueCountries(old.rights, firstGrant) : [];
    record = { ...record, rights: markRecheck(record.rights, due) };
    if (firstGrant && due.length) notes.push(`${docId} 已经授权，授权以前在${due.map((c) => (c === OTHER_STATES ? '其余生效国' : countryName(c))).join('、')}的查册不再有效，须重新查册`);
    files.set(m, join(dir, docId));
    records.set(docId, { record, text, from: old?.doc_id ?? docId });
    if (lacksText(chooseEffective(record.publications), record.raw_file)) textless.add(m);
    const lacking = awaited(record, text);
    if (!lacking) settled.done.push(...record.publications);
    else settled.missing.push({ publication: lacking, reason: blocked ?? ((m.effective === lacking && m.problems.join('；')) || '没有取到'), transient: !blocked && m.transient });
  }
  // 部位标在输入的那一件上；按部位查询时整个家族一并列出
  if (Object.keys(target.slots).length) {
    const seed = crawl.seed?.docId ?? '';
    const holder = records.get(renamed.get(seed) ?? seed) ?? [...records.values()][0]!;
    holder.record = { ...holder.record, domain_slots: joinSlots(holder.record.domain_slots, target.slots) };
  }

  for (const [id, { domain, slots, checked }] of target.docSlots ?? []) {
    const labelled = records.get(id);
    if (labelled) labelled.record = { ...labelled.record, domain_slots: joinSlots(labelled.record.domain_slots, { [domain]: slots }), ...(labelled.text ? markChecked({ record: labelled.record, text: labelled.text }, domain, checked) : {}) };
  }

  // 这次没有查到的成员也要看：母案可能刚成为成员，或换了编号
  const merged = new Set([...records.values()].map((r) => r.from));
  for (const { record, text } of family?.patents ?? []) {
    if (!merged.has(record.doc_id) && !renamed.has(record.doc_id) && !records.has(record.doc_id)) records.set(record.doc_id, { record, text, from: record.doc_id });
  }
  const members = new Set([...records.keys(), ...[...records.values()].flatMap((r) => r.record.publications)]);
  for (const [id, { record, text, from }] of records) {
    const relations = record.relations === 'UNKNOWN' ? record.relations : record.relations.map(({ parent: was, outside_family, ...r }) => {
      const parent = renamed.get(was) ?? was;
      return { ...r, parent, ...(outside_family && !members.has(parent) ? { outside_family } : {}) };
    });
    const before = family?.patents.find((p) => p.record.doc_id === from);
    put(`${id}.yaml`, rewrite(join(root, dir, `${from}.yaml`), before?.record, { ...record, doc_id: id, relations }));
    const existing = before?.text;
    if (text !== existing || id !== from) put(`${id}.text.json`, text && (text.claims.length || record.patent_right_type === 'design') ? JSON.stringify({ ...text, doc_id: id }, null, 1) : null);
  }
  for (const [from, to] of renamed) {
    if (from === to || records.has(from)) continue;
    put(`${from}.yaml`, null);
    put(`${from}.text.json`, null);
  }
  const previous = family?.record.members.map((id) => renamed.get(id) ?? id) ?? [];
  const complete = !partial && !crawl.members.some((m) => m.outcome === 'not_fetched' && !textless.has(m));
  if (!partial) for (const id of previous) if (![...files.values()].includes(join(dir, id))) notes.push(`${id} 在库里，但这次没有查到它属于这个家族，仍然保留`);
  const named = byTitle(crawl.members)[0]?.facts;
  const first = [...crawl.members].flatMap((m) => m.facts?.priorities ?? []).filter((r) => r.application && r.date).sort((a, b) => a.date!.localeCompare(b.date!))[0];
  const { family_id, title, assignee_or_author, priority_ref, members_checked_on, members: _old, ...rest } = family?.record ?? {
    family_id: target.familyId, title: named?.title ?? target.familyId, assignee_or_author: (crawl.seed?.facts ?? named)?.assignee ?? 'UNKNOWN',
    priority_ref: first && `${first.application} (${first.date})`, members: [], members_checked_on: on, applicable_architectures: [], symptom_tags: [],
  };
  if (!complete && !family) notes.push('有成员没有取到原文，家族清单可能还不全，取到后会接着查找');
  put('family.yaml', rewrite(join(root, dir, 'family.yaml'), family?.record, {
    family_id, title, assignee_or_author, priority_ref, members: [...new Set([...previous, ...records.keys()])], members_checked_on: complete ? on : members_checked_on, ...rest,
  }));
  return { records, changes, notes, files, settled };
}

/** 删去空目录，连同因此变空的上级。只剩访达留下的 .DS_Store 也算空 */
export function removeEmpty(root: string, dir: string): void {
  if (dir === '.') return;
  const path = join(root, dir);
  if (existsSync(path)) {
    if (readdirSync(path).some((n) => n !== '.DS_Store')) return;
    rmSync(join(path, '.DS_Store'), { force: true });
    rmdirSync(path);
  }
  removeEmpty(root, dirname(dir));
}

/** 全部写成，或一处也不改：先写好临时文件再逐个替换，中途失败就还原 */
export function write(to: string, changes: Changes): void {
  const parts: string[] = [];
  const created: string[] = [];
  const done: { path: string; before: string | null }[] = [];
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  try {
    for (const [file, content] of changes) {
      if (content === null) continue;
      const path = join(to, file);
      const dir = mkdirSync(dirname(path), { recursive: true });
      if (dir) created.push(dir);
      parts.push(`${path}.part`);
      writeFileSync(`${path}.part`, content);
    }
    // 先写后删；只改了大小写的，两个名字可能是同一个文件，先删旧的
    const wanted = new Set([...changes].flatMap(([file, content]) => (content === null ? [] : foldName(file))));
    const order = ([file, content]: [string, string | null]) => (content !== null ? 1 : wanted.has(foldName(file)) ? 0 : 2);
    for (const [file, content] of [...changes].sort((a, b) => order(a) - order(b))) {
      const path = join(to, file);
      const before = read(path);
      if (content === null) rmSync(path, { force: true });
      else renameSync(`${path}.part`, path);
      done.push({ path, before });
    }
    // 留下空目录，读取时会当成缺了记录
    for (const [file, content] of changes) if (content === null) removeEmpty(to, dirname(file));
  } catch (e) {
    const left: string[] = [];
    const undo = (path: string, run: () => void) => {
      try {
        run();
      } catch {
        left.push(path);
      }
    };
    for (const path of parts) undo(path, () => rmSync(path, { force: true }));
    for (const { path, before } of done.reverse()) undo(path, () => (before === null ? rmSync(path, { force: true }) : writeWhole(path, before)));
    for (const path of created) undo(path, () => rmSync(path, { recursive: true, force: true }));
    const reason = (e as Error).message;
    throw new UserError(left.length ? `写入记录失败，这些文件没能还原，请检查：${left.join('、')}。原因：${reason}` : `写入记录失败，已还原，没有保存。原因：${reason}`);
  }
}

/** 在 records/ 所在目录的副本里试做，做完删掉。原件不复制 */
export function inCopy<T>(root: string, run: (copy: string) => T): T {
  const copy = mkdtempSync(join(tmpdir(), 'mech-records-'));
  try {
    for (const dir of ['common', 'domains']) {
      if (existsSync(join(root, dir))) cpSync(join(root, dir), join(copy, dir), { recursive: true, filter: (from) => !(basename(from) === 'raw' || from.includes(`${sep}raw${sep}`)) });
    }
    return run(copy);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** 在副本里改好再检查，返回不合格的地方 */
export const tryChanges = (root: string, changes: Changes): Issue[] =>
  inCopy(root, (copy) => {
    write(copy, changes);
    return checkLibrary(readLibrary(copy)).filter((i) => i.level === 'error');
  });

/**
 * 全部合格才写入。取到的某一件不合格时，只把它改为解析失败，其余照常写入；crawl.members 随之更新。
 * store 负责写入
 */
export async function writeFamily(root: string, crawl: Crawl, target: Target, on: string, partial: boolean, store: (changes: Changes) => Promise<void>): Promise<Plan> {
  const cited = citationsIn(readLibrary(root));
  for (;;) {
    const plan = planFamily(root, crawl, target, on, partial, cited);
    if (!plan.changes.size) return plan;
    const errors = tryChanges(root, plan.changes);
    if (!errors.length) {
      await store(plan.changes);
      return plan;
    }
    const faults = new Map(crawl.members.filter((m) => isUsable(m.outcome)).flatMap((m) => {
      const own = errors.filter((e) => e.where.replace(/\.(?:yaml|text\.json)$/, '') === plan.files.get(m));
      return own.length ? [[m, [...new Set(own.map((e) => e.message))]] as [Member, string[]]] : [];
    }));
    if (!faults.size) throw new UserError(`有 ${errors.length} 处不合格，没有写入：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
    crawl.members = crawl.members.map((m): Member => (faults.has(m) ? { ...m, outcome: 'failed', text: undefined, problems: faults.get(m)!, transient: false } : m));
  }
}
