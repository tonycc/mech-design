import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EPC_STATES, OTHER_STATES, type PatentRecord, type PatentText, stripBlank, textHash } from '@mech-design/shared';
import { COMMON, type Family, type Issue, type Library, type PatentFile } from './library.ts';

/** 展开法律状态：每个国家一条，EP 的 OTHERS 换成其余生效国 */
export function expandRights(record: PatentRecord) {
  const named = new Set(record.rights.flatMap((r) => r.countries).filter((c) => c !== OTHER_STATES));
  return record.rights.flatMap(({ countries, ...rest }) =>
    countries
      .flatMap((c): readonly string[] => (c === OTHER_STATES ? EPC_STATES.filter((s) => !named.has(s)) : [c]))
      .map((country) => ({ country, ...rest })),
  );
}

/** 返回全部问题，包括读文件时发现的 */
export function checkLibrary(library: Library): Issue[] {
  const issues: Issue[] = [...library.issues];
  const error = (where: string, message: string) => issues.push({ level: 'error', where, message });
  const warn = (where: string, message: string) => issues.push({ level: 'warning', where, message });
  const unique = (what: string) => {
    const seen = new Map<string, string>();
    return (key: string, where: string) => {
      const first = seen.get(key);
      if (first !== undefined) error(where, `${what} ${key} 重复，另一处在 ${first}`);
      else seen.set(key, where);
    };
  };

  checkTerms(library, error);
  const uniqueFamily = unique('家族编号');
  const uniqueDoc = unique('专利编号');
  const uniquePublication = unique('公开号');
  for (const family of library.families) {
    uniqueFamily(family.record.family_id, family.where);
    checkFamily(library, family, error);
    for (const patent of family.patents) {
      uniqueDoc(patent.record.doc_id, patent.where);
      for (const p of patent.record.publications) uniquePublication(p, patent.where);
      checkPatent(library, family, patent, error, warn);
    }
  }
  checkKnowledge(library, error);
  return issues;
}

type Report = (where: string, message: string) => void;

function checkTerms(library: Library, error: Report) {
  const ids = new Map<string, string>();
  for (const [packageId, { terms }] of library.vocabularies) {
    // 同一个叫法只能指向一条用语；跨品类只和通用用语比，不同品类可以有同名零件
    const words = new Map<string, string>();
    if (packageId !== COMMON) {
      for (const t of library.vocabularies.get(COMMON)?.terms ?? []) for (const w of [t.name, ...t.synonyms]) words.set(w, t.id);
    }
    for (const term of terms) {
      const other = ids.get(term.id);
      if (other !== undefined) error(packageId, `标准用语编号 ${term.id} 重复，另一处在 ${other}`);
      ids.set(term.id, packageId);
      for (const word of new Set([term.name, ...term.synonyms])) {
        const owner = words.get(word);
        if (owner !== undefined) error(packageId, `“${word}”同时属于标准用语 ${owner} 和 ${term.id}`);
        words.set(word, term.id);
      }
      for (const part of term.includes) {
        if (part === term.name || term.synonyms.includes(part)) {
          error(packageId, `标准用语 ${term.id} 的“${part}”既是同义词又是所含零件`);
        }
      }
    }
  }
}

function checkFamily(library: Library, { where, packageId, record, patents }: Family, error: Report) {
  const members = new Set(record.members);
  const found = new Set(patents.map((p) => p.record.doc_id));
  if (members.size !== record.members.length) error(where, '成员清单有重复');
  for (const id of members) if (!found.has(id)) error(where, `成员 ${id} 没有可用的记录文件`);
  for (const id of found) if (!members.has(id)) error(where, `${id} 不在成员清单里`);

  const domains = new Set(patents.flatMap((p) => Object.entries(p.record.domain_slots)).flatMap(([d, s]) => (s.length ? [d] : [])));
  if (packageId === COMMON ? domains.size === 0 : !domains.has(packageId)) {
    error(where, '家族里没有一件标注功能部位，按部位查不到它');
  }
  for (const d of domains) {
    const known = library.vocabularies.get(d)?.architectures;
    for (const a of record.applicable_architectures) if (known && !known.has(a)) error(where, `${d} 没有子构型 ${a}`);
  }
}

function checkPatent(library: Library, family: Family, { where, record, text }: PatentFile, error: Report, warn: Report) {
  if (record.family_id !== family.record.family_id) error(where, `family_id ${record.family_id} 与所在家族不一致`);
  if (!record.doc_id.startsWith(record.country)) error(where, `doc_id 应以国别 ${record.country} 开头`);
  if (!record.publications.includes(record.effective_publication)) error(where, '拆解所用文本不在公开号清单里');
  if (text.doc_id !== record.doc_id || text.publication !== record.effective_publication) error(where, '全文文件与记录不是同一件或同一文本');
  if (record.relations !== 'UNKNOWN') {
    // 公开源给出的母案可能是申请号，也可能是公开号
    const known = new Set([...family.record.members, ...family.patents.flatMap((p) => p.record.publications)]);
    for (const { parent } of record.relations) if (!known.has(parent)) error(where, `母案 ${parent} 不在家族里`);
  }

  for (const [domain, slots] of Object.entries(record.domain_slots)) {
    const known = domain === COMMON ? undefined : library.vocabularies.get(domain);
    if (!known) error(where, `品类 ${domain} 不存在`);
    else for (const s of slots) if (!known.slots.has(s)) error(where, `${domain} 没有功能部位 ${s}`);
  }

  checkRights(where, record, error);
  checkClaims(where, record, text, error);

  // 部位只需在家族中的一件上标注，所以可用的用语范围按整个家族算
  const scopes = new Set([COMMON, family.packageId, ...family.patents.flatMap((p) => Object.keys(p.record.domain_slots))]);
  const terms = new Set([...scopes].flatMap((s) => library.vocabularies.get(s)?.terms ?? []).map((t) => t.id));
  for (const claim of record.independent_claims) {
    for (const e of claim.elements) for (const t of e.structure_terms) if (!terms.has(t)) error(where, `要件 ${e.id} 的标准用语 ${t} 不存在`);
  }

  const base = join(library.root, family.packageId === COMMON ? COMMON : join('domains', family.packageId));
  for (const file of [record.raw_file, ...(record.evidence_anchors?.cropped_views ?? [])]) {
    if (!existsSync(join(base, file))) warn(where, `原件缺失：${file}`);
  }
}

function checkRights(where: string, record: PatentRecord, error: Report) {
  const rights = expandRights(record);
  const countries = rights.map((r) => r.country);
  for (const c of new Set(countries)) if (countries.indexOf(c) !== countries.lastIndexOf(c)) error(where, `${c} 的法律状态重复`);
  if (record.country === 'EP') {
    const missing = EPC_STATES.filter((s) => !countries.includes(s));
    if (missing.length) error(where, `没有写明这些生效国的状态：${missing.join('、')}；查不到的归入 ${OTHER_STATES}`);
    for (const c of countries) if (!(EPC_STATES as readonly string[]).includes(c)) error(where, `${c} 不是 EP 专利的生效国`);
  } else if (countries.length !== 1 || countries[0] !== record.country) {
    error(where, `法律状态应只有 ${record.country} 一条`);
  }
  if (record.grant_state === 'published_only' && rights.some((r) => r.public_source_status === 'GRANTED_ACTIVE')) {
    error(where, '只公开未授权的申请不能标为已授权有效');
  }
}

function checkClaims(where: string, record: PatentRecord, text: PatentText, error: Report) {
  const claims = new Map(text.claims.map((c) => [c.claim_no, c]));
  if (claims.size !== text.claims.length) error(where, '全文文件里权利要求编号重复');
  for (const c of text.claims) {
    if (textHash(c.text) !== c.hash) error(where, `权利要求 ${c.claim_no} 的原文与校验值不符`);
    for (const n of c.refers_to) if (n === c.claim_no || !claims.has(n)) error(where, `权利要求 ${c.claim_no} 所引的 ${n} 无效`);
    const refers = c.refers_to.length > 0;
    if (refers ? c.kind === 'independent' || c.kind === 'deleted' : c.kind === 'dependent' || c.kind === 'cross_reference') {
      error(where, `权利要求 ${c.claim_no} 的类型与所引编号矛盾`);
    }
  }

  const numbers = (kind: string) => text.claims.filter((c) => c.kind === kind).map((c) => c.claim_no);
  const same = (a: readonly number[], b: readonly number[]) => JSON.stringify([...a].sort((x, y) => x - y)) === JSON.stringify([...b].sort((x, y) => x - y));
  const compare = (what: string, declared: readonly number[], parsed: readonly number[]) => {
    if (!same(declared, parsed)) error(where, `${what}应为 [${parsed.join(', ')}]，记录写的是 [${declared.join(', ')}]`);
  };
  const live = text.claims.filter((c) => c.kind !== 'deleted').length;
  if (record.total_claims_count !== live) error(where, `权利要求总数应为 ${live}，记录写的是 ${record.total_claims_count}`);
  compare('独立权利要求编号', record.independent_claim_numbers, numbers('independent'));
  compare('引用其他主题的编号', record.cross_reference_claim_numbers, numbers('cross_reference'));
  compare('待人工确认的编号', record.to_confirm_claim_numbers, numbers('to_confirm'));
  compare('已拆解的权利要求', record.independent_claims.map((c) => c.claim_no), record.parse_state === 'elements_done' ? numbers('independent') : []);

  const ids = new Set<string>();
  for (const { claim_no, elements } of record.independent_claims) {
    const own = stripBlank(claims.get(claim_no)?.text ?? '');
    const others = text.claims.filter((c) => c.claim_no !== claim_no).map((c) => c.text);
    let clean = true;
    for (const e of elements) {
      if (ids.has(e.id)) error(where, `要件编号 ${e.id} 重复`);
      ids.add(e.id);
      const quote = stripBlank(e.source_clause_quote);
      if (own.includes(quote)) continue;
      clean = false;
      const elsewhere = [...others, text.description].some((t) => stripBlank(t).includes(quote));
      error(where, elsewhere
        ? `DEPENDENT_CLAIM_POLLUTION 要件 ${e.id} 的引文不在权利要求 ${claim_no} 内，而在其他权利要求或说明书里`
        : `要件 ${e.id} 的引文在原文中找不到`);
    }
    if (clean && elements.map((e) => stripBlank(e.source_clause_quote)).join('') !== own) {
      error(where, `权利要求 ${claim_no} 的引文按顺序拼接后不等于全文，有遗漏、重复或顺序错误`);
    }
  }
}

function checkKnowledge(library: Library, error: Report) {
  const docs = new Map(library.families.flatMap((f) => f.patents).map((p) => [p.record.doc_id, p.text]));
  const seen = new Map<string, string>();
  for (const { where, packageId, record } of library.knowledge) {
    const first = seen.get(record.record_id);
    if (first !== undefined) error(where, `记录编号 ${record.record_id} 重复，另一处在 ${first}`);
    seen.set(record.record_id, where);
    for (const source of record.sources) {
      const [, id = '', anchor = ''] = /^(.+)#([^#]+)$/.exec(source) ?? [];
      const doc = docs.get(id);
      const found = anchor === 'description' ? doc?.description : doc?.claims.some((c) => String(c.claim_no) === anchor && c.kind !== 'deleted');
      if (!found) error(where, `${record.record_id} 的来源 ${source} 不存在`);
    }
    const vocabulary = library.vocabularies.get(packageId);
    if (packageId !== COMMON && record.applies_to) {
      for (const s of record.applies_to.component_slots) if (!vocabulary?.slots.has(s)) error(where, `${record.record_id} 的功能部位 ${s} 不存在`);
      for (const a of record.applies_to.architectures) {
        if (vocabulary?.architectures && !vocabulary.architectures.has(a)) error(where, `${record.record_id} 的子构型 ${a} 不存在`);
      }
    }
  }
  const cells = new Set<string>();
  for (const { where, packageId, record } of library.coverage) {
    const cell = `${packageId} ${record.country} ${record.component_slot}`;
    if (cells.has(cell)) error(where, `采集记录重复：${cell}`);
    cells.add(cell);
    if (!library.vocabularies.get(packageId)?.slots.has(record.component_slot)) error(where, `采集记录的功能部位 ${record.component_slot} 不存在`);
  }
}
