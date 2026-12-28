// 平台负责人登记采集记录。先存为待发布的改动，发布时写入该品类的 coverage.yaml，替换同一国家和部位以前的那条

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, type Handler, saveCoverageChange, UserError } from '@mech-design/server';
import { type ChangeOf, type CoverageInput, coverageOf, countryName, recordHash } from '@mech-design/shared';
import { isMap, isSeq, parseDocument, stringify } from 'yaml';
import { withRecords } from './commit-records.ts';
import { type Changes, readGood } from './family-records.ts';
import type { Library } from './library.ts';
import { mustApply } from './publish-changes.ts';

type Cell = Pick<CoverageInput, 'domain' | 'country' | 'slot'>;
const baseOf = (library: Library, { domain, country, slot }: Cell) =>
  recordHash(library.coverage.find((c) => c.packageId === domain && c.record.country === country && c.record.component_slot === slot)?.record ?? {});
const slotOf = (library: Library, { domain, slot }: Cell) => library.vocabularies.get(domain)?.componentSlots.find((s) => s.id === slot);

export function applyCoverage(root: string, library: Library, change: Omit<ChangeOf<'coverage'>, 'id'>): Changes {
  const { payload, baseHash } = change;
  if (!slotOf(library, payload)) throw new UserError('这个部位已经不在');
  if (baseOf(library, payload) !== baseHash) throw new UserError('登记以后，这个国家和部位的采集记录又变了');
  const where = join('domains', payload.domain, 'records/coverage.yaml');
  const record = coverageOf(change);
  const path = join(root, where);
  if (!existsSync(path)) return new Map([[where, stringify({ coverage: [record] }, { lineWidth: 0 })]]);
  const doc = parseDocument(readFileSync(path, 'utf8'));
  const list = doc.get('coverage');
  if (!isSeq(list)) throw new UserError(`${where} 的写法不能自动修改，请直接修改记录文件`);
  const at = list.items.findIndex((i) => isMap(i) && i.get('country') === record.country && i.get('component_slot') === record.component_slot);
  // 空清单写作 []，加进去的要分行写
  if (!list.items.length) list.flow = false;
  const node = doc.createNode(record);
  const old = list.items[at];
  if (isMap(old)) Object.assign(node, { flow: old.flow, comment: old.comment, commentBefore: old.commentBefore, spaceBefore: old.spaceBefore });
  if (at < 0) list.items.push(node);
  else list.items[at] = node;
  return new Map([[where, doc.toString({ lineWidth: 0, flowCollectionPadding: false })]]);
}

/** 同一国家和部位已有待发布的，换成这一次的 */
export const registerCoverage = ({ db, root }: { db: Db; root: string }, payload: CoverageInput, handler: Handler): Promise<object> =>
  withRecords({ db, root }, async () => {
    const library = readGood(root);
    const slot = slotOf(library, payload);
    if (!slot) throw new UserError('这个部位已经不在，请刷新页面');
    const { domain, country } = payload;
    const change = { kind: 'coverage' as const, target: `${domain}/${payload.slot}/${country}`, title: `${library.vocabularies.get(domain)!.name} ${slot.name} ${countryName(country)}`, payload, baseHash: baseOf(library, payload), ...handler };
    mustApply(library, [change]);
    await saveCoverageChange(db, change);
    return {};
  });
