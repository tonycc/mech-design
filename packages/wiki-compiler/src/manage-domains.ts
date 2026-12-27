// 在页面上管理品类和部位：改品类的 domain_schema.yaml，与因此变化的页面一起写入并发布，保存后立即生效

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type Db, domainInUse, type DomainManager, forgetLabels, lockDomains, UserError } from '@mech-design/server';
import type { ComponentSlot, PatentRecord } from '@mech-design/shared';
import { Document, parse, parseDocument, type YAMLMap, type YAMLSeq } from 'yaml';
import { commitRecords, mustPass, type Tx, withRecords } from './commit-records.ts';
import { type Changes, readGood, removeEmpty, rewrite } from './family-records.ts';
import { COMMON, type Library, readLibrary } from './library.ts';
import { uncheckedSlots } from './unchecked-slots.ts';
import { foldName } from './wiki-files.ts';

/** 页面上能填写的几项；其余都是人写进文件的 */
const OWN_KEYS = ['name', 'component_slots', 'structure_terms'];

type Place = { db: Db; root: string };
const domainDir = (domain: string) => `domains/${domain}`;
const schemaFile = (domain: string) => `${domainDir(domain)}/domain_schema.yaml`;
const domainOf = (library: Library, domain: string) => (domain === COMMON ? undefined : library.vocabularies.get(domain));

/** 名称只差大小写的也算相同：部位名用作页面的文件名 */
function mustBeNew(kind: '品类' | '部位', others: ComponentSlot[], { id, name }: { id?: string; name: string }): void {
  const same = others.find((o) => foldName(o.name) === foldName(name) || o.id === name);
  if (same) throw new UserError(`名称与已有的${kind}“${same.name}”相同，请换一个`);
  if (id !== undefined && others.some((o) => o.id === id || o.name === id)) throw new UserError(`${kind}编号 ${id} 已被使用，请换一个`);
}

const flowMap = (doc: Document, slot: ComponentSlot) => doc.createNode({ id: slot.id, name: slot.name }, { flow: true }) as YAMLMap;

/** 改动品类的 domain_schema.yaml，注释保留 */
function editSchema(root: string, domain: string, change: (doc: Document, slots: YAMLSeq<YAMLMap>) => void): Changes {
  const doc = parseDocument(readFileSync(join(root, schemaFile(domain)), 'utf8'));
  change(doc as unknown as Document, doc.get('component_slots') as YAMLSeq<YAMLMap>);
  return new Map([[schemaFile(domain), doc.toString({ lineWidth: 0, flowCollectionPadding: false })]]);
}

/** 以前删掉的部位用过同一编号的，去掉“按它判断过”的标记，否则新部位不会列入待补标 */
function forgetChecked(root: string, library: Library, domain: string, slot: string, changes: Changes): void {
  for (const { where, record } of library.families.flatMap((f) => f.patents)) {
    if (!record.slots_checked?.[domain]?.includes(slot)) continue;
    const { slots_checked: checked, slots_checked_claims: claims, ...rest } = record;
    const own = checked![domain]!.filter((s) => s !== slot);
    const { [domain]: _, ...others } = checked!;
    const left = own.length ? { ...checked, [domain]: own } : others;
    const after: PatentRecord = Object.keys(left).length ? { ...rest, slots_checked: left, slots_checked_claims: claims } : rest;
    changes.set(where, rewrite(join(root, where), record, after));
  }
}

/** 记录里还有哪些内容在用它 */
function contentOn(root: string, library: Library, domain: string, slot: string | null): string | undefined {
  const own = (packageId: string) => packageId === domain;
  if (library.families.some((f) => (slot === null && own(f.packageId)) || f.patents.some((p) => (slot === null ? p.record.domain_slots[domain]?.length : p.record.domain_slots[domain]?.includes(slot))))) return '已有专利';
  if (library.knowledge.some((k) => (slot === null ? own(k.packageId) : (own(k.packageId) || k.packageId === COMMON) && k.record.applies_to?.component_slots.includes(slot)))) return '已有设计知识';
  if (library.coverage.some((c) => own(c.packageId) && (slot === null || c.record.component_slot === slot))) return '已有采集记录';
  const schema = parse(readFileSync(join(root, schemaFile(domain)), 'utf8')) as Record<string, unknown> & { structure_options?: { component_slots?: string[] }[] };
  if (slot === null) {
    const written = Object.keys(schema).filter((key) => !OWN_KEYS.includes(key) && !(Array.isArray(schema[key]) && !schema[key].length));
    return written.length ? `${schemaFile(domain)} 里有人写的 ${written.join('、')}` : undefined;
  }
  const options = schema.structure_options;
  return Array.isArray(options) && options.some((o) => o.component_slots?.includes(slot)) ? '已有结构选项' : undefined;
}

/** 目录里除了品类定义和生成的页面，还有哪些文件。原件等不由程序删除 */
function otherFiles(root: string, library: Library, domain: string): string[] {
  const known = new Set([schemaFile(domain), ...library.pages.map((p) => p.where)]);
  return readdirSync(join(root, domainDir(domain)), { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory() && e.name !== '.DS_Store')
    .map((e) => relative(root, join(e.parentPath, e.name)).normalize('NFC'))
    .filter((f) => !known.has(f));
}

/** 别处留下的空目录会让品类目录删不掉 */
function dropEmptyDirs(root: string, domain: string): void {
  const dirs = readdirSync(join(root, domainDir(domain)), { recursive: true, withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => relative(root, join(e.parentPath, e.name)));
  for (const dir of dirs.sort((a, b) => b.length - a.length)) removeEmpty(root, dir);
}

export function domainManager(place: Place): DomainManager {
  const { root } = place;
  /** 抓取等操作占着记录时稍等 */
  const run = <T>(work: (library: Library, save: (changes: Changes, settle?: (tx: Tx) => Promise<object>, noDomains?: boolean) => Promise<void>) => Promise<T>) =>
    withRecords(place, (alive) => work(readGood(root), async (changes, settle = async () => ({}), noDomains = false) => {
      mustPass(root, changes);
      await commitRecords({ ...place, alive }, changes, { settle, noDomains, words: { action: '保存', untouched: '品类与部位没有改动' } });
    }), 5_000);
  const domainsOf = (library: Library) => [...library.vocabularies].map(([id, v]) => ({ id, name: v.name }));

  return {
    create: ({ id, name, slot }) => run(async (library, save) => {
      mustBeNew('品类', domainsOf(library), { id, name });
      const doc = new Document({ name, component_slots: [], structure_terms: [] });
      (doc.get('component_slots') as unknown as YAMLSeq).add(flowMap(doc, slot));
      const changes: Changes = new Map([[schemaFile(id), doc.toString({ lineWidth: 0, flowCollectionPadding: false })]]);
      forgetChecked(root, library, id, slot.id, changes);
      await save(changes);
      return {};
    }),

    addSlot: (domain, slot) => run(async (library, save) => {
      const vocabulary = domainOf(library, domain);
      if (!vocabulary) return null;
      mustBeNew('部位', vocabulary.componentSlots, slot);
      const changes = editSchema(root, domain, (doc, slots) => slots.add(flowMap(doc, slot)));
      forgetChecked(root, library, domain, slot.id, changes);
      await save(changes);
      const after = readLibrary(root);
      return { unchecked: after.families.filter((f) => uncheckedSlots(after, f)[domain]?.includes(slot.id)).length };
    }),

    rename: (domain, slot, name) => run(async (library, save) => {
      const vocabulary = domainOf(library, domain);
      const now = slot === null ? vocabulary : vocabulary?.componentSlots.find((s) => s.id === slot);
      if (!vocabulary || !now) return null;
      if (now.name === name) return {};
      if (slot === null) mustBeNew('品类', domainsOf(library).filter((d) => d.id !== domain), { name });
      else mustBeNew('部位', vocabulary.componentSlots.filter((s) => s.id !== slot), { name });
      await save(editSchema(root, domain, (doc, slots) => {
        if (slot === null) doc.set('name', name);
        else slots.items.find((s) => s.get('id') === slot)!.set('name', name);
      }));
      return {};
    }),

    remove: (domain, slot) => run(async (library, save) => {
      const vocabulary = domainOf(library, domain);
      const name = slot === null ? vocabulary?.name : vocabulary?.componentSlots.find((s) => s.id === slot)?.name;
      if (!vocabulary || name === undefined) return null;
      const refuse = (reason: string | undefined) => { if (reason) throw new UserError(`不能删除“${name}”：${reason}`); };
      refuse(contentOn(root, library, domain, slot));
      let changes: Changes;
      if (slot === null) {
        const others = otherFiles(root, library, domain);
        refuse(others.length ? `${domainDir(domain)}/ 里还有别的文件：${others.slice(0, 3).join('、')}${others.length > 3 ? ` 等 ${others.length} 个` : ''}` : undefined);
        // 检查用的副本也会带上空目录，须先清掉
        dropEmptyDirs(root, domain);
        // 人改过的页面平时不动，这里连同目录一起删
        changes = new Map([schemaFile(domain), ...library.pages.filter((p) => p.packageId === domain).map((p) => p.where)].map((f) => [f, null]));
      } else {
        refuse(vocabulary.componentSlots.length < 2 ? '每个品类至少要有一个部位' : undefined);
        changes = editSchema(root, domain, (_, slots) => { slots.items = slots.items.filter((s) => s.get('id') !== slot); });
      }
      await save(changes, async (tx) => {
        await lockDomains(tx, 'removing');
        refuse(await domainInUse(tx, domain, slot));
        await forgetLabels(tx, domain, slot);
        return {};
      }, slot === null);
      return {};
    }),
  };
}
