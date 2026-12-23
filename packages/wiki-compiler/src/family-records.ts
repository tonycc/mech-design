// 把取到的家族合并进 records/。已有的要件、部位和查册结果不动，只补缺的

import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { UserError } from '@mech-design/server';
import { OTHER_STATES, PatentText, type PatentRecord, type RightRecord } from '@mech-design/shared';
import { parseDocument, stringify } from 'yaml';
import { checkLibrary } from './check.ts';
import type { Crawl, Member } from './crawler.ts';
import { type Family, type PatentFile, readLibrary } from './library.ts';
import { chooseEffective, grantStateOf, rightTypeOf } from './patent-number.ts';
import { writeWhole } from './sources/page-fetcher.ts';

export interface Target { packageId: string; family?: Family | undefined; familyId: string; slots: Record<string, string[]> }
type Changes = Map<string, string | null>;

/** 把记录写回原文件，没变的内容和注释都保留 */
function rewrite(path: string, before: object | undefined, record: Record<string, unknown>): string {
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

const INACTIVE = /^(?:ceased|expired|withdrawn|abandoned|revoked|lapsed)/i;

/** 公开源状态只作参考；程序从不写白灯 */
export function rightsOf(m: Member, on: string): RightRecord[] {
  const status = m.facts?.status;
  const granted = grantStateOf(m.effective) === 'granted';
  const given = m.outcome === 'not_fetched' ? '没有取到' : status ? `公开源标为 ${status}` : '公开源没有给出法律状态';
  const country = m.effective.slice(0, 2);
  const inactive = INACTIVE.test(status ?? '');
  const pending = !granted && /^(?:active|pending)$/i.test(status ?? '');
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

const numbers = (text: PatentText | undefined, kind: string) => text?.claims.filter((c) => c.kind === kind).map((c) => c.claim_no) ?? [];

function recordOf(m: Member, crawl: Crawl, target: Target, old: PatentRecord | undefined, on: string): PatentRecord {
  const base = target.packageId === 'common' ? 'common/' : `domains/${target.packageId}/`;
  const raw = m.page?.rawFile;
  const kept = old && (old.effective_publication === m.effective && old.parse_state !== 'not_fetched' || old.rights.some((r) => r.official_register_verified)) ? old.rights : undefined;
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
    relations: crawl.relations.get(m.docId) ?? old?.relations ?? 'UNKNOWN',
    domain_slots: old?.domain_slots ?? {},
    source_url: m.url ?? `https://patents.google.com/patent/${m.effective}`,
    ...(raw && m.outcome !== 'not_fetched' ? { raw_file: raw.startsWith(base) ? raw.slice(base.length) : raw } : {}),
    ...(old?.evidence_anchors ? { evidence_anchors: old.evidence_anchors } : {}),
    rights: kept ?? rightsOf(m, on),
    total_claims_count: m.text?.claims.filter((c) => c.kind !== 'deleted').length ?? 0,
    independent_claim_numbers: numbers(m.text, 'independent'),
    cross_reference_claim_numbers: numbers(m.text, 'cross_reference'),
    to_confirm_claim_numbers: numbers(m.text, 'to_confirm'),
    independent_claims: [],
    ...(old?.scope_vs_us ? { scope_vs_us: old.scope_vs_us } : {}),
  };
}

const TITLE_FIRST = ['CN', 'TW', 'US', 'EP'];
/** 家族名称取中文原文，没有的取英文 */
const byTitle = (members: Member[]) =>
  [...members].filter((m) => m.facts?.title).sort((a, b) => rank(a) - rank(b));
const rank = (m: Member) => (TITLE_FIRST.indexOf(m.docId.slice(0, 2)) + 5) % 5;

/** 算出要改哪些文件；partial 表示这次只查了一部分成员，不更新核对日期 */
export function planFamily(root: string, crawl: Crawl, target: Target, on: string, partial: boolean): { changes: Changes; notes: string[] } {
  const { family } = target;
  const dir = family?.where ?? join(target.packageId === 'common' ? 'common' : join('domains', target.packageId), 'records/patents', target.familyId);
  const changes: Changes = new Map();
  const notes: string[] = [];
  const renamed = new Map<string, string>();
  const put = (name: string, content: string | null) => {
    const path = join(dir, name);
    if (content === null ? existsSync(join(root, path)) : !existsSync(join(root, path)) || readFileSync(join(root, path), 'utf8') !== content) changes.set(path, content);
  };
  /** 同一申请先前可能因为都没取到而分成几条，取到后并成一条；第一条是要沿用的 */
  const oldOf = (m: Member): PatentFile[] => {
    const all = family?.patents.filter((p) => p.record.doc_id === m.docId || p.record.publications.some((x) => m.publications.includes(x))) ?? [];
    const order = (p: PatentFile) => (p.record.doc_id === m.docId ? 0 : p.record.parse_state === 'not_fetched' ? 2 : 1);
    return all.sort((a, b) => order(a) - order(b));
  };

  const records = new Map<string, { record: PatentRecord; text: PatentText | undefined; from: string }>();
  for (const m of crawl.members) {
    const [current, ...others] = oldOf(m);
    const old = current && {
      ...current.record,
      publications: [...new Set([current, ...others].flatMap((p) => p.record.publications))],
      domain_slots: Object.assign({}, ...others.map((p) => p.record.domain_slots), current.record.domain_slots) as PatentRecord['domain_slots'],
    };
    const oldText = current?.text;
    const missing = m.outcome === 'not_fetched' || m.outcome === 'failed';
    // 临时编号的件仍未取到时，保留原来的编号
    const member = missing && old && m.docId === m.effective ? { ...m, docId: old.doc_id } : m;
    if (old && old.doc_id !== member.docId) renamed.set(old.doc_id, member.docId);
    for (const p of others) renamed.set(p.record.doc_id, member.docId);
    const had = old && (old.parse_state === 'elements_done' || old.parse_state === 'not_split');
    // 这次的页面漏列了授权文本时，不能退回公开文本
    const better = had && chooseEffective([...old.publications, ...member.publications].map((publication) => ({ publication }))) === old.effective_publication;
    const sameText = had && old.effective_publication === member.effective;
    let record: PatentRecord;
    let text: PatentText | undefined;
    if ((better && !sameText) || (sameText && (missing || !oldText?.description_incomplete || m.outcome !== 'complete'))) {
      // 已有可用原文，不重写；只补文本清单和母案关系
      record = {
        ...old, publications: [...new Set([...old.publications, ...member.publications])],
        relations: old.relations === 'UNKNOWN' ? (crawl.relations.get(member.docId) ?? 'UNKNOWN') : old.relations,
      };
      text = oldText;
    } else {
      record = recordOf(member, crawl, target, old, on);
      text = member.text && PatentText.parse({ ...member.text, doc_id: member.docId });
      const unchanged = sameText && text && JSON.stringify(text.claims) === JSON.stringify(oldText?.claims);
      // 只补说明书时，拆好的要件仍然有效
      if (unchanged) record = { ...record, parse_state: old.parse_state, independent_claims: old.independent_claims, ...(old.dependent_claims_warning ? { dependent_claims_warning: old.dependent_claims_warning } : {}) };
      else if (old?.independent_claims.length) notes.push(`${member.docId} 换成了 ${member.effective}，原来拆解的要件作废，须重新拆解`);
    }
    records.set(record.doc_id, { record, text, from: old?.doc_id ?? record.doc_id });
  }
  // 部位标在输入的那一件上；按部位查询时整个家族一并列出
  if (Object.keys(target.slots).length) {
    const holder = records.get(crawl.seed?.docId ?? '') ?? [...records.values()][0]!;
    holder.record = { ...holder.record, domain_slots: { ...holder.record.domain_slots, ...target.slots } };
  }

  for (const [id, { record, text, from }] of records) {
    const relations = record.relations === 'UNKNOWN' ? record.relations : record.relations.map((r) => ({ ...r, parent: renamed.get(r.parent) ?? r.parent }));
    const before = family?.patents.find((p) => p.record.doc_id === from);
    put(`${id}.yaml`, rewrite(join(root, dir, `${from}.yaml`), before?.record, { ...record, relations }));
    const existing = before?.text;
    if (text !== existing || id !== from) put(`${id}.text.json`, text && (text.claims.length || record.patent_right_type === 'design') ? JSON.stringify(text, null, 1) : null);
  }
  for (const [from, to] of renamed) {
    if (from === to || records.has(from)) continue;
    put(`${from}.yaml`, null);
    put(`${from}.text.json`, null);
  }
  const previous = family?.record.members.map((id) => renamed.get(id) ?? id) ?? [];
  const members = [...new Set([...previous, ...records.keys()])];
  const complete = !partial && !crawl.members.some((m) => m.outcome === 'not_fetched');
  if (!partial) for (const id of previous) if (!records.has(id)) notes.push(`${id} 在库里，但这次没有查到它属于这个家族，仍然保留`);
  const named = byTitle(crawl.members)[0]?.facts;
  const first = [...crawl.members].flatMap((m) => m.facts?.priorities ?? []).filter((r) => r.application && r.date).sort((a, b) => a.date!.localeCompare(b.date!))[0];
  const { family_id, title, assignee_or_author, priority_ref, members_checked_on, members: _old, ...rest } = family?.record ?? {
    family_id: target.familyId, title: named?.title ?? target.familyId, assignee_or_author: (crawl.seed?.facts ?? named)?.assignee ?? 'UNKNOWN',
    priority_ref: first && `${first.application} (${first.date})`, members: [], members_checked_on: on, applicable_architectures: [], symptom_tags: [],
  };
  if (!complete && !family) notes.push('有成员没有取到原文，家族清单可能还不全，取到后会接着查找');
  put('family.yaml', rewrite(join(root, dir, 'family.yaml'), family?.record, {
    family_id, title, assignee_or_author, priority_ref, members, members_checked_on: complete ? on : members_checked_on, ...rest,
  }));
  return { changes, notes };
}

/** 先在副本里检查，全部合格才写入，不会留下通不过检查的记录 */
export function applyChanges(root: string, changes: Changes): void {
  if (!changes.size) return;
  const copy = mkdtempSync(join(tmpdir(), 'mech-fetch-'));
  const write = (to: string) => {
    for (const [path, content] of changes) if (content !== null) writeWhole(join(to, path), content);
    for (const [path, content] of changes) if (content === null) rmSync(join(to, path), { force: true });
  };
  try {
    for (const dir of ['common', 'domains']) {
      if (existsSync(join(root, dir))) cpSync(join(root, dir), join(copy, dir), { recursive: true, filter: (from) => !(basename(from) === 'raw' || from.includes(`${sep}raw${sep}`)) });
    }
    write(copy);
    const errors = checkLibrary(readLibrary(copy)).filter((i) => i.level === 'error');
    if (errors.length) throw new UserError(`有 ${errors.length} 处不合格，没有写入：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
    write(root);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
