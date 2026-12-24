// 公开源法律状态与记录的比对。只找出变化，不改记录和灯号

import { type Db, readStatusCheck, saveStatusCheck } from '@mech-design/server';
import { explainLight, type PatentRecord } from '@mech-design/shared';

/** 同一类里的不同写法不算变化，如 Expired - Fee Related 与 Expired - Lifetime */
const kindOf = (status: string, published: boolean): string => {
  if (/^(?:ceased|expired|withdrawn|abandoned|revoked|lapsed)/i.test(status)) return 'INACTIVE_REPORTED';
  if (/^pending/i.test(status) || (published && /^active/i.test(status))) return 'PENDING';
  if (/^active/i.test(status)) return 'GRANTED_ACTIVE';
  return status.toLowerCase();
};
/** 程序写入的备注里有公开源当时的原话 */
const noted = (record: PatentRecord) => record.rights.map((r) => /^公开源标为 (.+?)（/.exec(r.note ?? '')?.[1]).find(Boolean);

/** 与记录相比变了没有；变了的返回记录所依据的状态。first 是第一次看到的状态，记录里没有写明时才用 */
export function changedFrom(record: PatentRecord, first: string, latest: string): string | null {
  const published = record.grant_state === 'published_only';
  const now = kindOf(latest, published);
  const before = noted(record);
  if (before) return kindOf(before, published) === now ? null : before;
  // 欧洲专利各国的状态不同，不能与总状态比
  const own = record.country === 'EP' ? undefined : record.rights.find((r) => r.countries.includes(record.country));
  if (own && own.public_source_status !== 'UNKNOWN' && own.public_source_status !== 'PARSE_FAILED') {
    if (own.public_source_status === now) return null;
    return explainLight({ parseState: 'elements_done' }, { publicSourceStatus: own.public_source_status, officialRegisterVerified: false, statusLight: 'YELLOW' }).reason.split('，')[0]!;
  }
  return kindOf(first, published) === now ? null : first;
}

/** 记下公开源现在的状态；页面没有写明状态的不算变化。返回变化前的状态 */
export async function checkStatus(db: Db, record: PatentRecord, latest: string | undefined, on: string): Promise<string | null> {
  if (!latest) return null;
  const old = await readStatusCheck(db, record.doc_id);
  const verified = record.rights.every((r) => r.official_register_verified);
  let first = old?.first ?? latest;
  let from: string | null;
  if (old && verified) {
    // 查过册的以登记簿为准，不再比记录里公开源的旧状态；变化之后查过册的，以后与查册时的状态比
    if (old.changedOn && record.rights.every((r) => r.checked_on && r.checked_on >= old.changedOn!)) first = old.latest;
    const published = record.grant_state === 'published_only';
    from = kindOf(first, published) === kindOf(latest, published) ? null : first;
  } else {
    from = changedFrom(record, first, latest);
    if (!old && from !== null) first = from;
  }
  await saveStatusCheck(db, record.doc_id, { first, latest, changedFrom: from, on });
  return from;
}
