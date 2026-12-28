// 修改历史：每次改了什么，以及恢复到以前的一版。恢复先存为待发布的改动，发布时才改记录

import { collectionSchema, type Db, type Handler, pendingChanges, saveRestore, schema, UserError } from '@mech-design/server';
import { type ChangeOf, type CoverageRecord, type FamilyRecord, type HistoryEntry, type HistoryList, type HistoryQuery, type KnowledgeRecord, type PatentRecord, type PatentText, RECORD_NAME, type RecordHistory, type RecordVersion, recordHash } from '@mech-design/shared';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import { loadGood, loadLibrary, type Place, withRecords } from './commit-records.ts';
import { changedLabels, describeChange, namesOf, titleOf } from './describe-record.ts';
import { commonVocabulary, type Library, vocabularyOf } from './library.ts';
import { mustApply } from './publish-changes.ts';
import { change as setRecord, type Changes, COMMON, recordKey, type RecordKind, type StoredRecord } from './records.ts';

type Restore = Omit<ChangeOf<'restore'>, 'id'>;
type Restorable = Restore['payload']['record'];
const RESTORABLE: readonly RecordKind[] = ['family', 'patent', 'knowledge', 'reference', 'coverage'] satisfies Restorable[];
const canRestore = (kind: RecordKind): kind is Restorable => RESTORABLE.includes(kind);
const { libraryHistory: h, libraryRecords } = schema;
const { ingestJobs } = collectionSchema;
const PAGE = 100;
/** 第一次导入的整套内容不逐条列 */
const FIRST = 1;

type Row = typeof h.$inferSelect;
const stored = (row: Pick<Row, 'kind' | 'recordId' | 'domainId'>, content: object | null | undefined): StoredRecord | null => (content ? { kind: row.kind, id: row.recordId, domainId: row.domainId, content } : null);

/** 取自公开源或官方登记簿的事实。恢复以前的处理结果时保留现在的，免得把已经变了的法律状态带回来，或凭旧记录变成白灯 */
const FACTS = ['family_id', 'country', 'patent_right_type', 'publications', 'effective_publication', 'text_language', 'grant_state', 'relations', 'source_url', 'raw_file', 'rights'] as const satisfies (keyof PatentRecord)[];
const factsOf = (p: PatentRecord) => Object.fromEntries(FACTS.flatMap((k) => (p[k] === undefined ? [] : [[k, p[k]]])));
const omit = (content: object, keys: readonly string[]) => Object.fromEntries(Object.entries(content).filter(([k]) => !keys.includes(k)));
const REVIEW = ['reviewed_by', 'reviewed_on', 'reviewed_hash'];
/** 拆解所依据的权利要求原文；没有原文的为 null */
const textBasis = (text: object | null | undefined) => (text ? recordHash([(text as PatentText).publication, (text as PatentText).claims.map((c) => [c.claim_no, c.hash])]) : null);

/** 恢复时所看的现在内容；事实另有变化的不影响 */
const basisOf = (now: StoredRecord | undefined) => recordHash([now ? (now.kind === 'patent' ? omit(now.content, FACTS) : now.content) : null]);

/** 恢复后写成什么。以前的人工核对不再有效，须重新核对。不能恢复的抛出 UserError */
function restored(library: Library, { record: kind, content: text, text: basis }: Pick<Restore['payload'], 'record' | 'content' | 'text'>, id: string): object {
  const old = JSON.parse(text) as object;
  const now = library.records.get(recordKey(kind, id))?.content;
  if (kind === 'knowledge') return { ...(omit(old, REVIEW) as KnowledgeRecord), reviewed_by: null };
  if (kind === 'coverage') return { ...(omit(old, ['official_check_note']) as CoverageRecord), official_check_result: null, checked_by: null };
  if (kind === 'reference') return old;
  if (!now) throw new UserError(`这${kind === 'family' ? '个家族' : '件专利'}已经移除，不能恢复。请重新导入`);
  if (kind === 'family') return { ...old, members: (now as FamilyRecord).members, members_checked_on: (now as FamilyRecord).members_checked_on };
  if (textBasis(library.records.get(recordKey('text', id))?.content) !== basis) throw new UserError('那一版依据的权利要求原文与现在的不同，不能恢复');
  return { ...omit(old, [...REVIEW, ...FACTS]), ...factsOf(now as PatentRecord) };
}

export function applyRestore(library: Library, { target, payload, baseHash }: Restore): Changes {
  const { record: kind, domainId } = payload;
  if (basisOf(library.records.get(recordKey(kind, target))) !== baseHash) throw new UserError('列入以后，这一条的内容又变了');
  const changes: Changes = new Map();
  setRecord(changes, library, { kind, id: target, domainId, content: restored(library, payload, target) });
  return changes;
}

const existingJobs = async (db: Db, rows: { jobId: number | null }[]) => {
  const ids = [...new Set(rows.flatMap((r) => r.jobId ?? []))];
  return new Set(ids.length ? (await db.select({ id: ingestJobs.id }).from(ingestJobs).where(inArray(ingestJobs.id, ids))).map((j) => j.id) : []);
};
const entryOf = (row: Omit<Row, 'content'>, title: string, jobs: Set<number>): HistoryEntry => ({
  id: row.id, at: new Date(row.at).toISOString(), kind: row.kind === 'text' ? 'patent' : row.kind, recordId: row.recordId, title, action: row.action, by: row.by, jobId: row.jobId, jobExists: row.jobId !== null && jobs.has(row.jobId), version: row.version,
});

/** 最近的改动，新的在前。专利和它的原文同一次改的合成一条；第一次导入的不列 */
export async function listHistory(db: Db, { q, who, before }: HistoryQuery): Promise<HistoryList> {
  const same = sql`p.kind = h.kind and p.record_id = h.record_id`;
  const where: SQL[] = [
    sql`h.revision > ${FIRST}`,
    // 原文与专利一起改的，看专利那一条
    sql`(h.kind <> 'text' or not exists (select 1 from library_history p where p.kind = 'patent' and p.record_id = h.record_id and p.revision = h.revision))`,
  ];
  if (before) where.push(sql`h.id < ${before}`);
  if (who) where.push(who === 'person' ? sql`h.by is not null` : sql`h.by is null`);
  // 删除的没有内容，按上一版的找
  const fields = ['statement', 'title', 'effective_publication', 'name'].map((k) => sql`c.content->>${sql.raw(`'${k}'`)}`);
  if (q) where.push(sql`(strpos(lower(concat_ws(' ', h.record_id, h.by, case when h.job_id is not null then '任务 ' || h.job_id end)), lower(${q})) > 0 or (h.kind <> 'text' and exists (select 1 from (select coalesce(h.content, (select p.content from library_history p where ${same} and p.id < h.id order by p.id desc limit 1)) as content) c where strpos(lower(concat_ws(' ', ${sql.join(fields, sql`, `)})), lower(${q})) > 0)))`);
  const { rows } = await db.execute<Omit<Row, 'at'> & { at: string; previous: object | null; previousDomain: string | null; textChanged: boolean }>(sql`
    select h.id::int as id, h.revision, h.kind, h.record_id as "recordId", h.domain_id as "domainId", h.action, h.by, h.job_id as "jobId", h.version, h.at,
      case when h.kind <> 'text' then h.content end as content, previous.content as previous, previous.domain_id as "previousDomain",
      h.kind = 'text' or exists (select 1 from library_history p where p.kind = 'text' and p.record_id = h.record_id and p.revision = h.revision) as "textChanged"
    from (select h.* from library_history h where ${sql.join(where, sql` and `)} order by h.id desc limit ${PAGE + 1}) h
    left join lateral (select p.content, p.domain_id from library_history p where ${same} and p.id < h.id and h.kind <> 'text' order by p.id desc limit 1) previous on true
    order by h.id desc`);
  const shown = rows.slice(0, PAGE);
  const jobs = await existingJobs(db, shown);
  const names = namesOf({ vocabularies: new Map((await db.select().from(libraryRecords).where(eq(libraryRecords.kind, 'domain'))).map((r) => [r.id, r.id === COMMON ? commonVocabulary((r.content as { structure_terms: never[] }).structure_terms) : vocabularyOf(r.id, r.content as never)])) });
  return {
    more: rows.length > PAGE,
    rows: shown.map((row) => {
      const at = new Date(row.at);
      if (row.kind === 'text') return { ...entryOf({ ...row, at }, row.recordId, jobs), changed: '原文' };
      const [then, now] = [stored({ ...row, domainId: row.previousDomain ?? row.domainId }, row.previous), stored(row, row.content)];
      const changed = changedLabels(describeChange(then, now, names));
      return { ...entryOf({ ...row, at }, titleOf((now ?? then)!, names), jobs), changed: row.textChanged && then && now ? `${changed}、原文` : changed };
    }),
  };
}

/** 一条记录的全部历史。专利连同它的原文。没有这一条时返回 null */
export async function recordHistory(place: Pick<Place, 'db' | 'root'>, wanted: string, id: string): Promise<RecordHistory | null> {
  const { db } = place;
  const kind = (Object.keys(RECORD_NAME) as RecordKind[]).find((k) => k === wanted);
  if (!kind || kind === 'text') return null;
  const rows = await db.select().from(h).where(and(inArray(h.kind, kind === 'patent' ? ['patent', 'text'] : [kind]), eq(h.recordId, id))).orderBy(asc(h.id));
  if (!rows.length) return null;
  const library = await loadLibrary(place);
  const names = namesOf(library);
  const jobs = await existingJobs(db, rows);
  const pending = (await pendingChanges(db)).find((c) => c.kind === 'restore' && c.payload.record === kind && c.target === id) as ChangeOf<'restore'> | undefined;
  const now = library.records.get(recordKey(kind, id));
  const versions: RecordVersion[] = [];
  let main: StoredRecord | null = null;
  let text: StoredRecord | null = null;
  for (const revision of [...new Set(rows.map((r) => r.revision))]) {
    const own = rows.filter((r) => r.revision === revision);
    const [mainRow, textRow] = [own.find((r) => r.kind === kind), own.find((r) => r.kind === 'text')];
    const next: StoredRecord | null = mainRow ? stored(mainRow, mainRow.content) : main;
    const nextText: StoredRecord | null = textRow ? stored(textRow, textRow.content) : text;
    const differences = [...(mainRow ? describeChange(main, next, names) : []), ...(textRow && (!mainRow || (main && next)) ? describeChange(text, nextText, names).map((d) => (d.label === '内容' ? { ...d, label: '原文' } : d)) : [])];
    const title = titleOf((next ?? main ?? nextText ?? text)!, names);
    const version: RecordVersion = { ...entryOf(mainRow ?? textRow!, title, jobs), differences, state: null, reason: null, preview: [] };
    if (mainRow && next && canRestore(kind)) {
      if (pending?.payload.historyId === mainRow.id) version.state = 'pending';
      else {
        try {
          const content = restored(library, { record: kind, content: JSON.stringify(next.content), text: textBasis(nextText?.content) }, id);
          version.preview = now ? describeChange(now, { ...next, content }, names) : describeChange(null, next, names);
          if (version.preview.length) version.state = 'restorable';
        } catch (e) {
          if (!(e instanceof UserError)) throw e;
          version.reason = e.message;
        }
      }
    }
    versions.push(version);
    main = next;
    text = nextText;
  }
  versions.reverse();
  // 最新的一条就是现在的内容；删掉了的没有现在的内容
  if (now) Object.assign(versions[0]!, { state: 'now', reason: null, preview: [] });
  return { kind, recordId: id, title: now ? titleOf(now, names) : versions[0]!.title, basis: basisOf(now), versions };
}

/** 恢复到 historyId 那一版，存为待发布的改动；没有这一版时返回 null */
export const restoreRecord = (place: Pick<Place, 'db' | 'root'>, historyId: number, basis: string, handler: Handler): Promise<object | null> =>
  withRecords(place.db, async () => {
    const { db } = place;
    const [row] = await db.select().from(h).where(eq(h.id, historyId));
    if (!row) return null;
    const { kind, recordId: id, domainId, content } = row;
    if (!canRestore(kind)) throw new UserError(kind === 'domain' ? '品类和用语请在“品类与部位”和“标准用语”页修改' : '原文由程序从原件提取，不能恢复');
    if (!content) throw new UserError('这一版是删除，没有内容可以恢复');
    const library = await loadGood(place);
    const now = library.records.get(recordKey(kind, id));
    if (basisOf(now) !== basis) throw new UserError('这一条刚刚又有改动，没有保存。请刷新页面，看过现在的内容再恢复');
    const [text] = kind === 'patent' ? await db.select({ content: h.content }).from(h).where(and(eq(h.kind, 'text'), eq(h.recordId, id), sql`${h.revision} <= ${row.revision}`)).orderBy(sql`${h.id} desc`).limit(1) : [];
    const change: Restore = {
      kind: 'restore', target: id, title: titleOf(now ?? stored(row, content)!, namesOf(library)), baseHash: basis, ...handler,
      payload: { record: kind, domainId, historyId, at: row.at.toISOString(), content: JSON.stringify(content), text: textBasis(text?.content) },
    };
    if (!applyRestore(library, change).size) throw new UserError('与现在的内容相同，不用恢复');
    mustApply(library, [change]);
    await saveRestore(db, change);
    return {};
  });
