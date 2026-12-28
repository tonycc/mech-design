// 平台负责人登记官方登记簿的查册结果。先存为待发布的改动，发布时才改记录里的法律状态。白灯只从这里来

import { type Db, type Handler, pendingChanges, saveRegisterChange, UserError } from '@mech-design/server';
import { type ChangeOf, countryName, OTHER_STATES, type PatentRecord, RECHECK, recordHash, type RegisterCheckInput, type RightRecord } from '@mech-design/shared';
import { expandRights } from './check.ts';
import { loadGood, withRecords } from './commit-records.ts';
import type { Library } from './library.ts';
import { hasGrant } from './patent-number.ts';
import { mustApply } from './publish-changes.ts';
import { change as setRecord, type Changes } from './records.ts';

type Register = Omit<ChangeOf<'register'>, 'id'>;
const patentOf = (library: Library, docId: string) => library.families.flatMap((f) => f.patents.map(({ record }) => ({ packageId: f.packageId, record }))).find((p) => p.record.doc_id === docId);

/** 一国的登记所依据的内容；没有这一国的法律状态时返回 undefined。其他国家变了不影响 */
function baseOf(record: PatentRecord, country: string): string | undefined {
  const right = expandRights(record).find((r) => r.country === country);
  return right && recordHash([right, record.publications, record.grant_state]);
}

/** 把这几国从原来的条目里拆出来，写上查册结果。公开源的状态和备注是事实，不改；没有授权文本的查得有效也只是黄灯 */
function withCheck(record: PatentRecord, countries: string[], { payload: p, by, on }: Register): RightRecord[] {
  const named = new Set(record.rights.flatMap((r) => r.countries));
  const light = p.result === '失效' ? 'WHITE' : hasGrant(record.publications) ? 'RED' : 'YELLOW';
  return record.rights.flatMap((right) => {
    const own = countries.filter((c) => right.countries.includes(c) || (right.countries.includes(OTHER_STATES) && !named.has(c)));
    if (!own.length) return [right];
    const rest = right.countries.filter((c) => !own.includes(c));
    const checked: RightRecord = { ...right, countries: own, official_register_verified: true, status_light: light, checked_by: by, checked_on: on, register_name: p.registerName, query_ref: p.queryRef };
    if (checked.note) checked.note = checked.note.replace(`，${RECHECK}`, '');
    return [checked, ...(rest.length ? [{ ...right, countries: rest }] : [])];
  });
}

export function applyRegister(library: Library, change: Register): Changes {
  const { docId, bases } = change.payload;
  const patent = patentOf(library, docId);
  if (!patent) throw new UserError(`${docId} 已经移除`);
  const { packageId, record } = patent;
  const changed = Object.entries(bases).filter(([country, base]) => baseOf(record, country) !== base).map(([country]) => countryName(country));
  if (changed.length) throw new UserError(`登记以后，这件专利在${changed.join('、')}的法律状态或公开文本又变了，请重新查册`);
  const changes: Changes = new Map();
  setRecord(changes, library, { kind: 'patent', id: docId, domainId: packageId, content: { ...record, rights: withCheck(record, Object.keys(bases), change) } });
  return changes;
}

/** 同一件专利一次可以登记几个国家，合成一项；已有待发布的，这几国换成这一次的，其余国家不动 */
export const registerCheck = ({ db, root }: { db: Db; root: string }, docId: string, { countries, publications, ...input }: RegisterCheckInput, handler: Handler): Promise<object | null> =>
  withRecords(db, async () => {
    const library = await loadGood({ db, root });
    const record = patentOf(library, docId)?.record;
    if (!record) return null;
    if (record.patent_right_type === 'design') throw new UserError('外观设计不在筛查范围，不用查册');
    if (recordHash([...record.publications].sort()) !== recordHash([...publications].sort())) throw new UserError('这件专利的公开文本有变化，请刷新页面，核对后再登记');
    const publication = record.effective_publication;
    const make = (payload: Omit<Register['payload'], 'bases'>, bases: Record<string, string>, by: Handler): Register => {
      const names = Object.keys(bases);
      return {
        kind: 'register', target: `${docId}/${names.join(',')}`, title: `${publication} ${names.length > 6 ? `${names.length} 个国家` : names.map(countryName).join('、')}`,
        payload: { ...payload, bases }, baseHash: recordHash(bases), ...by,
      };
    };
    const bases = Object.fromEntries(countries.map((country) => {
      const base = baseOf(record, country);
      if (!base) throw new UserError(`${docId} 在 ${country} 没有法律状态，不能登记查册`);
      return [country, base];
    }));
    const change = make({ docId, publication, ...input }, bases, handler);
    mustApply(library, [change]);
    // 以前登记的里面去掉这几国，剩下的照旧
    const replaced = (await pendingChanges(db)).filter((c) => c.kind === 'register' && c.payload.docId === docId && countries.some((x) => x in c.payload.bases)) as ChangeOf<'register'>[];
    const left = replaced.flatMap(({ payload, by, on }) => {
      const rest = Object.fromEntries(Object.entries(payload.bases).filter(([c]) => !countries.includes(c)));
      return Object.keys(rest).length ? [make(payload, rest, { by, on })] : [];
    });
    await saveRegisterChange(db, [...left, change], replaced.map((c) => c.id));
    return {};
  });
