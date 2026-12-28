// 平台负责人登记采集记录。先存为待发布的改动，发布时才写入，替换同一国家和部位以前的那条

import { type Db, type Handler, saveCoverageChange, UserError } from '@mech-design/server';
import { type ChangeOf, type CoverageInput, coverageOf, countryName, recordHash } from '@mech-design/shared';
import { loadGood, withRecords } from './commit-records.ts';
import { coverageId, type Library } from './library.ts';
import { mustApply } from './publish-changes.ts';
import { change as setRecord, type Changes } from './records.ts';

type Cell = Pick<CoverageInput, 'domain' | 'country' | 'slot'>;
const baseOf = (library: Library, { domain, country, slot }: Cell) =>
  recordHash(library.coverage.find((c) => c.packageId === domain && c.record.country === country && c.record.component_slot === slot)?.record ?? {});
const slotOf = (library: Library, { domain, slot }: Cell) => library.vocabularies.get(domain)?.componentSlots.find((s) => s.id === slot);

export function applyCoverage(library: Library, change: Omit<ChangeOf<'coverage'>, 'id'>): Changes {
  const { payload, baseHash } = change;
  if (!slotOf(library, payload)) throw new UserError('这个部位已经不在');
  if (baseOf(library, payload) !== baseHash) throw new UserError('登记以后，这个国家和部位的采集记录又变了');
  const record = coverageOf(change);
  const changes: Changes = new Map();
  setRecord(changes, library, { kind: 'coverage', id: coverageId(payload.domain, record), domainId: payload.domain, content: record });
  return changes;
}

/** 同一国家和部位已有待发布的，换成这一次的 */
export const registerCoverage = ({ db, root }: { db: Db; root: string }, payload: CoverageInput, handler: Handler): Promise<object> =>
  withRecords(db, async () => {
    const library = await loadGood({ db, root });
    const slot = slotOf(library, payload);
    if (!slot) throw new UserError('这个部位已经不在，请刷新页面');
    const { domain, country } = payload;
    const change = { kind: 'coverage' as const, target: `${domain}/${payload.slot}/${country}`, title: `${library.vocabularies.get(domain)!.name} ${slot.name} ${countryName(country)}`, payload, baseHash: baseOf(library, payload), ...handler };
    mustApply(library, [change]);
    await saveCoverageChange(db, change);
    return {};
  });
