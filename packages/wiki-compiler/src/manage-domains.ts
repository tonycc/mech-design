// 在页面上管理品类和部位，保存后立即生效

import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { domainInUse, type DomainManager, forgetLabels, type Handler, lockDomains, UserError } from '@mech-design/server';
import type { ComponentSlot, DomainVocabulary, PatentRecord } from '@mech-design/shared';
import { applyChanges, mustPass } from './build-library.ts';
import { foldName } from './check.ts';
import { commitRecords, loadGood, type Place, type Tx, withRecords } from './commit-records.ts';
import { COMMON, type Library } from './library.ts';
import { change, type Changes, contentAfter, remove } from './records.ts';
import { uncheckedSlots } from './unchecked-slots.ts';

/** 页面上能填写的几项；其余都是导入的 */
const OWN_KEYS = ['name', 'component_slots', 'structure_terms'];

const domainDir = (domain: string) => `domains/${domain}`;
const domainOf = (library: Library, domain: string) => (domain === COMMON ? undefined : library.vocabularies.get(domain));

/** 名称只差大小写的也算相同，否则分不清是哪一个 */
function mustBeNew(kind: '品类' | '部位', others: ComponentSlot[], { id, name }: { id?: string; name: string }): void {
  const same = others.find((o) => foldName(o.name) === foldName(name) || o.id === name);
  if (same) throw new UserError(`名称与已有的${kind}“${same.name}”相同，请换一个`);
  if (id !== undefined && others.some((o) => o.id === id || o.name === id)) throw new UserError(`${kind}编号 ${id} 已被使用，请换一个`);
}

/** 改动品类的定义 */
function editDomain(library: Library, domain: string, edit: (now: DomainVocabulary) => DomainVocabulary): Changes {
  const changes: Changes = new Map();
  change(changes, library, { kind: 'domain', id: domain, domainId: domain, content: edit(contentAfter<DomainVocabulary>(changes, library, 'domain', domain)!) });
  return changes;
}

/** 以前删掉的部位用过同一编号的，去掉“按它判断过”的标记，否则新部位不会列入待补标 */
function forgetChecked(library: Library, domain: string, slot: string, changes: Changes): void {
  for (const { packageId, record } of library.families.flatMap((f) => f.patents.map((p) => ({ packageId: f.packageId, record: p.record })))) {
    if (!record.slots_checked?.[domain]?.includes(slot)) continue;
    const { slots_checked: checked, slots_checked_claims: claims, ...rest } = record;
    const own = checked![domain]!.filter((s) => s !== slot);
    const { [domain]: _, ...others } = checked!;
    const left = own.length ? { ...checked, [domain]: own } : others;
    const after: PatentRecord = Object.keys(left).length ? { ...rest, slots_checked: left, slots_checked_claims: claims } : rest;
    change(changes, library, { kind: 'patent', id: record.doc_id, domainId: packageId, content: after });
  }
}

/** 记录里还有哪些内容在用它 */
function contentOn(library: Library, domain: string, slot: string | null): string | undefined {
  const own = (packageId: string) => packageId === domain;
  if (library.families.some((f) => (slot === null && own(f.packageId)) || f.patents.some((p) => (slot === null ? p.record.domain_slots[domain]?.length : p.record.domain_slots[domain]?.includes(slot))))) return '已有专利';
  if (library.knowledge.some((k) => (slot === null ? own(k.packageId) : (own(k.packageId) || k.packageId === COMMON) && k.record.applies_to?.component_slots.includes(slot)))) return '已有设计知识';
  if (library.coverage.some((c) => own(c.packageId) && (slot === null || c.record.component_slot === slot))) return '已有采集记录';
  const schema = contentAfter<Record<string, unknown> & { structure_options?: { component_slots?: string[] }[] }>(new Map(), library, 'domain', domain)!;
  if (slot === null) {
    const written = Object.keys(schema).filter((key) => !OWN_KEYS.includes(key) && !(Array.isArray(schema[key]) && !schema[key].length));
    return written.length ? `品类定义里有导入的 ${written.join('、')}` : undefined;
  }
  const options = schema.structure_options;
  return Array.isArray(options) && options.some((o) => o.component_slots?.includes(slot)) ? '已有结构选项' : undefined;
}

/** 目录里还有哪些原件等文件。它们不由程序删除；以前的版本留下的记录和页面已经不用，不算 */
function filesOf(root: string, domain: string): string[] {
  const dir = join(root, domainDir(domain));
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory() && e.name !== '.DS_Store').map((e) => relative(root, join(e.parentPath, e.name)).normalize('NFC')).filter((f) => !/^domains\/[^/]+\/(?:domain_schema\.yaml$|records\/|wiki\/)/.test(f));
}

export function domainManager(place: Place): DomainManager {
  const { root } = place;
  /** 抓取等操作占着记录时稍等 */
  const run = <T>({ by }: Handler, work: (library: Library, save: (changes: Changes, settle?: (tx: Tx) => Promise<object>) => Promise<void>) => Promise<T>) =>
    withRecords(place.db, async (alive) => {
      const library = await loadGood(place);
      return work(library, async (changes, settle) => {
        mustPass(library, changes);
        await commitRecords({ ...place, alive }, library, changes, { ...(settle ? { settle } : {}), action: '管理品类与部位', by, words: { action: '保存', untouched: '品类与部位没有改动' } });
      });
    }, 5_000);
  const domainsOf = (library: Library) => [...library.vocabularies].map(([id, v]) => ({ id, name: v.name }));

  return {
    create: ({ id, name, slot }, handler) => run(handler, async (library, save) => {
      mustBeNew('品类', domainsOf(library), { id, name });
      const changes: Changes = new Map();
      change(changes, library, { kind: 'domain', id, domainId: id, content: { name, component_slots: [slot], structure_terms: [] } });
      forgetChecked(library, id, slot.id, changes);
      await save(changes);
      return {};
    }),

    addSlot: (domain, slot, handler) => run(handler, async (library, save) => {
      const vocabulary = domainOf(library, domain);
      if (!vocabulary) return null;
      mustBeNew('部位', vocabulary.componentSlots, slot);
      const changes = editDomain(library, domain, (d) => ({ ...d, component_slots: [...d.component_slots, slot] }));
      forgetChecked(library, domain, slot.id, changes);
      await save(changes);
      const after = applyChanges(library, changes);
      return { unchecked: after.families.filter((f) => uncheckedSlots(after, f)[domain]?.includes(slot.id)).length };
    }),

    rename: (domain, slot, name, handler) => run(handler, async (library, save) => {
      const vocabulary = domainOf(library, domain);
      const now = slot === null ? vocabulary : vocabulary?.componentSlots.find((s) => s.id === slot);
      if (!vocabulary || !now) return null;
      if (now.name === name) return {};
      if (slot === null) mustBeNew('品类', domainsOf(library).filter((d) => d.id !== domain), { name });
      else mustBeNew('部位', vocabulary.componentSlots.filter((s) => s.id !== slot), { name });
      await save(editDomain(library, domain, (d) => (slot === null ? { ...d, name } : { ...d, component_slots: d.component_slots.map((s) => (s.id === slot ? { ...s, name } : s)) })));
      return {};
    }),

    remove: (domain, slot, handler) => run(handler, async (library, save) => {
      const vocabulary = domainOf(library, domain);
      const name = slot === null ? vocabulary?.name : vocabulary?.componentSlots.find((s) => s.id === slot)?.name;
      if (!vocabulary || name === undefined) return null;
      const refuse = (reason: string | undefined) => { if (reason) throw new UserError(`不能删除“${name}”：${reason}`); };
      refuse(contentOn(library, domain, slot));
      let changes: Changes;
      if (slot === null) {
        const others = filesOf(root, domain);
        refuse(others.length ? `${domainDir(domain)}/ 里还有文件：${others.slice(0, 3).join('、')}${others.length > 3 ? ` 等 ${others.length} 个` : ''}` : undefined);
        changes = new Map();
        remove(changes, library, 'domain', domain);
      } else {
        refuse(vocabulary.componentSlots.length < 2 ? '每个品类至少要有一个部位' : undefined);
        changes = editDomain(library, domain, (d) => ({ ...d, component_slots: d.component_slots.filter((s) => s.id !== slot) }));
      }
      await save(changes, async (tx) => {
        await lockDomains(tx, 'removing');
        refuse(await domainInUse(tx, domain, slot));
        await forgetLabels(tx, domain, slot);
        return {};
      });
      return {};
    }),
  };
}
