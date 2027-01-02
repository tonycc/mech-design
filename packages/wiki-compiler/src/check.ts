import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { claimsHash, currentWording, EPC_STATES, OTHER_STATES, type PatentRecord, type PatentText, narrowerTerms, type StructureTerm, textHash, withConfirmedKinds } from '@mech-design/shared';
import { knowledgeHash, patentHash } from './content-hash.ts';
import type { Family, Issue, Library, PatentFile } from './library.ts';
import { languageProblem, mentionedClaims, officeUses } from './original-text.ts';
import { hasGrant } from './patent-number.ts';
import { compareAgain } from './claim-differences.ts';
import { mergedId, mergedLibrary } from './merged-library.ts';
import { VOCABULARY } from './records.ts';
import { sourceState } from './source-basis.ts';
import { auditQuotes } from './verbatim-claim-auditor.ts';

/** 展开法律状态：每个国家一条，EP 的 OTHERS 换成其余生效国 */
export function expandRights(record: PatentRecord) {
  const named = new Set(record.rights.flatMap((r) => r.countries).filter((c) => c !== OTHER_STATES));
  return record.rights.flatMap(({ countries, ...rest }) =>
    countries
      .flatMap((c): readonly string[] => (c === OTHER_STATES ? EPC_STATES.filter((s) => !named.has(s)) : [c]))
      .map((country) => ({ country, ...rest })),
  );
}

/** 返回全部问题，包括读取时发现的 */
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
  checkSymptoms(library, error, warn);
  const uniqueFamily = unique('家族编号');
  const uniqueDoc = unique('专利编号');
  const uniquePublication = unique('公开号');
  for (const family of library.families) {
    uniqueFamily(family.record.family_id, family.where);
    checkFamily(family, error);
    for (const patent of family.patents) {
      uniqueDoc(patent.record.doc_id, patent.where);
      for (const p of patent.record.publications) uniquePublication(p, patent.where);
      checkPatent(library, family, patent, error, warn);
    }
  }
  checkKnowledge(library, error, warn);
  return issues;
}

type Report = (where: string, message: string) => void;

function checkSymptoms({ vocabulary, knowledge, families }: Library, error: Report, warn: Report) {
  // 重名不报错：不同产品可以有同名的现象，显示时附上出处
  const ids = new Set<string>();
  for (const { id } of vocabulary.symptom_tags) {
    if (ids.has(id)) error(VOCABULARY, `故障现象 ${id} 重复`);
    ids.add(id);
  }
  const explained = new Set(knowledge.flatMap((k) => k.record.symptom_tags));
  for (const { where, record } of families) {
    for (const s of record.symptom_tags) {
      if (!ids.has(s)) error(where, `故障现象 ${s} 没有登记`);
      else if (!explained.has(s)) warn(where, `故障现象 ${s} 没有对应的失效模式，按现象只能查到专利`);
    }
  }
  for (const { where, record } of knowledge) for (const s of record.symptom_tags) if (!ids.has(s)) error(where, `${record.record_id} 的故障现象 ${s} 没有登记`);
}

/** 只认编号：不同产品的零件可以同名，是不是同一个由归并判断 */
function checkTerms({ vocabulary: { structure_terms: terms } }: Library, error: Report) {
  const byId = new Map<string, StructureTerm>();
  for (const t of terms) {
    if (byId.has(t.id)) error(VOCABULARY, `标准用语编号 ${t.id} 重复`);
    byId.set(t.id, t);
  }
  for (const term of terms) {
    for (const part of term.includes) {
      if (part === term.id) error(VOCABULARY, `标准用语 ${term.id} 的所含零件是它自己`);
      else if (!byId.has(part)) error(VOCABULARY, `标准用语 ${term.id} 所含的 ${part} 不存在；这里写用语编号`);
    }
    if (!term.same_as) continue;
    const into = byId.get(term.same_as);
    if (!into) error(VOCABULARY, `标准用语 ${term.id} 归并到的 ${term.same_as} 不存在`);
    else if (into.same_as || into.kind !== '零件') error(VOCABULARY, `标准用语 ${term.id} 只能归并到标准名称，${into.id} ${into.same_as ? '自己也归并到别的用语' : '不是零件'}`);
  }
}

function checkFamily({ where, record, patents }: Family, error: Report) {
  const members = new Set(record.members);
  const found = new Set(patents.map((p) => p.record.doc_id));
  if (members.size !== record.members.length) error(where, '成员清单有重复');
  for (const id of members) if (!found.has(id)) error(where, `成员 ${id} 没有可用的记录文件`);
  for (const id of found) if (!members.has(id)) error(where, `${id} 不在成员清单里`);
}

function checkPatent(library: Library, family: Family, { where, record, text }: PatentFile, error: Report, warn: Report) {
  if (record.family_id !== family.record.family_id) error(where, `family_id ${record.family_id} 与所在家族不一致`);
  if (!record.doc_id.startsWith(record.country)) error(where, `doc_id 应以国别 ${record.country} 开头`);
  if (!record.publications.includes(record.effective_publication)) error(where, '拆解所用文本不在公开号清单里');
  if (text.doc_id !== record.doc_id || text.publication !== record.effective_publication) error(where, '全文文件与记录不是同一件或同一文本');
  if (record.relations !== 'UNKNOWN') {
    // 公开源给出的母案可能是申请号，也可能是公开号
    const known = new Set([...family.record.members, ...family.patents.flatMap((p) => p.record.publications)]);
    for (const { parent, outside_family } of record.relations) {
      if (outside_family ? known.has(parent) : !known.has(parent)) {
        error(where, outside_family ? `母案 ${parent} 已在家族里，不应再写 outside_family` : `母案 ${parent} 不在家族里`);
      }
    }
  }

  checkRights(where, record, error);
  checkClaims(where, record, text, error);
  checkOriginalText(where, record, text, error);

  const terms = new Set(library.vocabulary.structure_terms.map((t) => t.id));
  for (const claim of record.independent_claims) {
    for (const e of claim.elements) for (const t of e.structure_terms) if (!terms.has(t)) error(where, `技术特征 ${e.id} 的标准用语 ${t} 不存在`);
  }

  for (const file of [record.raw_file ?? [], record.evidence_anchors?.cropped_views ?? []].flat()) {
    if (file.split('/').includes('..')) error(where, `原件路径 ${file} 不能含 ..`);
    else if (!file.startsWith('originals/')) error(where, `原件路径 ${file} 须写完整，以 originals/ 开头`);
    else if (!existsSync(join(library.root, file))) warn(where, `原件缺失：${file}`);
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
  const granted = hasGrant(record.publications);
  // 授权文本还没有换用的，查得有效也标红灯
  if (record.grant_state === 'published_only' && !granted && rights.some((r) => r.public_source_status !== 'GRANTED_ACTIVE' && r.status_light === 'RED')) error(where, '只公开未授权的申请不能标红灯');
  if (granted && rights.some((r) => r.official_register_verified && r.status_light === 'YELLOW')) error(where, '已有授权文本，查册有效的应为红灯');
}

function checkClaims(where: string, record: PatentRecord, text: PatentText, error: Report) {
  // 类型以人确认的为准；程序解析的类型与所引编号是否矛盾，仍按全文文件查
  const decided = withConfirmedKinds(record, text).claims;
  const claims = new Map(text.claims.map((c) => [c.claim_no, c]));
  if (claims.size !== text.claims.length) error(where, '全文文件里权利要求编号重复');
  const last = Math.max(0, ...claims.keys());
  const gaps = Array.from({ length: last }, (_, i) => i + 1).filter((n) => !claims.has(n));
  if (gaps.length) error(where, `全文文件缺少权利要求 ${gaps.join('、')}；原文已删除的也要保留编号并标为 deleted`);
  // 外观设计可以没有权利要求；解析失败的本来就不完整，查询时会照样列出
  if (record.patent_right_type !== 'design' && record.parse_state !== 'failed' && record.parse_state !== 'not_fetched') {
    const needed = record.parse_state === 'elements_done' ? ['independent'] : ['independent', 'to_confirm'];
    if (!decided.some((c) => needed.includes(c.kind))) error(where, '全文文件里没有独立权利要求，可能没有提取全');
  }
  for (const n of circular(text)) error(where, `权利要求 ${n} 的引用形成循环`);
  for (const c of text.claims) {
    if (textHash(c.text) !== c.hash) error(where, `权利要求 ${c.claim_no} 的原文与校验值不符`);
    for (const n of c.refers_to) if (n === c.claim_no || !claims.has(n)) error(where, `权利要求 ${c.claim_no} 所引的 ${n} 无效`);
    const refers = c.refers_to.length > 0;
    if (refers ? c.kind === 'independent' || c.kind === 'deleted' : c.kind === 'dependent' || c.kind === 'cross_reference') {
      error(where, `权利要求 ${c.claim_no} 的类型与所引编号矛盾`);
    }
  }

  const confirmed = record.confirmed_claim_kinds ?? [];
  for (const { claim_no, hash } of confirmed) {
    if (!claims.has(claim_no)) error(where, `人工确认了类型的权利要求 ${claim_no} 不存在`);
    else if (hash !== claimsHash(text.claims)) error(where, `权利要求 ${claim_no} 的类型是对照以前的原文确认的，原文已变，须重新确认`);
    if (confirmed.filter((c) => c.claim_no === claim_no).length > 1) error(where, `权利要求 ${claim_no} 的类型确认重复`);
  }

  const numbers = (kind: string) => decided.filter((c) => c.kind === kind).map((c) => c.claim_no);
  const same = (a: readonly number[], b: readonly number[]) => JSON.stringify([...a].sort((x, y) => x - y)) === JSON.stringify([...b].sort((x, y) => x - y));
  const compare = (what: string, declared: readonly number[], parsed: readonly number[]) => {
    if (!same(declared, parsed)) error(where, `${what}应为 [${parsed.join(', ')}]，记录写的是 [${declared.join(', ')}]`);
  };
  const live = decided.filter((c) => c.kind !== 'deleted').length;
  if (record.total_claims_count !== live) error(where, `权利要求总数应为 ${live}，记录写的是 ${record.total_claims_count}`);
  compare('独立权利要求编号', record.independent_claim_numbers, numbers('independent'));
  compare('引用其他主题的编号', record.cross_reference_claim_numbers, numbers('cross_reference'));
  compare('待人工确认的编号', record.to_confirm_claim_numbers, numbers('to_confirm'));
  const split = record.independent_claims.map((c) => c.claim_no);
  if (!record.elements_outdated) compare('已拆解的权利要求', split, record.parse_state === 'elements_done' ? numbers('independent') : []);
  // 上一次的结果可以少几条，不能混入别的
  else if (new Set(split).size !== split.length || split.some((n) => !numbers('independent').includes(n))) error(where, `保留的上一次拆解只能是独立权利要求 [${numbers('independent').join(', ')}]，记录写的是 [${split.join(', ')}]`);

  const ids = new Set<string>();
  for (const { claim_no, elements } of record.independent_claims) {
    for (const { id } of elements) {
      if (ids.has(id)) error(where, `技术特征编号 ${id} 重复`);
      ids.add(id);
    }
    for (const problem of auditQuotes(claim_no, elements, text)) error(where, problem);
  }
}

/** 沿引用关系会绕回自己的权利要求 */
function circular(text: PatentText): number[] {
  const refs = new Map(text.claims.map((c) => [c.claim_no, c.refers_to]));
  return [...refs.keys()].filter((start) => {
    const seen = new Set<number>();
    const queue = [...(refs.get(start) ?? [])];
    for (let n = queue.pop(); n !== undefined; n = queue.pop()) {
      if (n === start) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      queue.push(...(refs.get(n) ?? []));
    }
    return false;
  });
}

function checkOriginalText(where: string, record: PatentRecord, text: PatentText, error: Report) {
  // 没取到原文时不知道欧洲专利用的是哪种语言
  if (record.parse_state !== 'not_fetched' && !officeUses(record.country, record.text_language)) error(where, `${record.country} 的专利原文不会是 ${record.text_language}，须用该国原文`);
  const claims = text.claims.filter((c) => c.kind !== 'deleted');
  for (const [part, content] of [['权利要求', claims.map((c) => c.text).join('\n')], ['说明书', text.description]] as const) {
    const problem = languageProblem(content, record.text_language);
    if (problem) error(where, `${part}${problem}，须用该国原文，不得用机器翻译`);
  }
  const exists = new Set(claims.map((c) => c.claim_no));
  for (const c of claims) {
    const missed = [...mentionedClaims(c.text)].filter((n) => n !== c.claim_no && exists.has(n) && !c.refers_to.includes(n));
    if (missed.length) error(where, `权利要求 ${c.claim_no} 的原文还引用了 ${missed.join('、')}，refers_to 没有记全`);
  }
}

function checkKnowledge(library: Library, error: Report, warn: Report) {
  const docs = new Map(library.families.flatMap((f) => f.patents).map((p) => [p.record.doc_id, withConfirmedKinds(p.record, p.text)]));
  const references = new Map<string, string>();
  for (const { where, record } of library.references) {
    const first = references.get(record.ref_id);
    if (first !== undefined) error(where, `来源编号 ${record.ref_id} 重复，另一处在 ${first}`);
    if (docs.has(record.ref_id)) error(where, `来源编号 ${record.ref_id} 与专利编号相同`);
    references.set(record.ref_id, where);
  }
  // 同一指标全库只用一种单位，不做换算，否则数值无法直接比较
  const units = new Map<string, { unit: string; recordId: string; where: string }>();
  const seen = new Map<string, string>();
  for (const { where, record } of library.knowledge) {
    if (record.metric !== undefined && record.unit !== undefined) {
      const first = units.get(record.metric);
      if (!first) units.set(record.metric, { unit: record.unit, recordId: record.record_id, where });
      else if (first.unit !== record.unit) {
        error(where, `指标 ${record.metric} 混用单位：${record.record_id}（${where}）用 ${record.unit}，${first.recordId}（${first.where}）用 ${first.unit}`);
      }
    }
    const first = seen.get(record.record_id);
    if (first !== undefined) error(where, `记录编号 ${record.record_id} 重复，另一处在 ${first}`);
    if (docs.has(record.record_id)) error(where, `记录编号 ${record.record_id} 与专利编号相同，报告错误时分不清是哪一条`);
    seen.set(record.record_id, where);
    const state = sourceState(library, record);
    if (state?.changed) warn(where, `${record.record_id} 的来源已变，等待重新提炼`);
    if (state?.same) {
      for (const text of state.lost) error(where, `${record.record_id} 的引文在所标的原文里找不到，须逐字摘抄：${text.slice(0, 60)}`);
      const { comparison } = record.source_basis!;
      if (comparison && currentWording(record.literal_check ?? '') !== compareAgain(library, comparison)!.text) error(where, `${record.record_id} 写的各国结果与技术特征记录不符`);
    }
    for (const { source } of record.source_quotes ?? []) {
      const id = source.split('#')[0]!;
      if (references.has(id)) error(where, `${record.record_id} 的引文出自 ${id}，论文、标准和手册的原文不写进记录`);
      else if (!record.source_basis!.texts?.[source] && !record.source_basis!.comparison) error(where, `${record.record_id} 的 source_basis 没有写 ${source} 的校验值`);
    }
    for (const source of record.sources) {
      const [, id = '', anchor = ''] = /^([^#]+)#([^#]+)$/.exec(source) ?? [];
      // 提炼以后来源换了文本的，标为来源已变，不拦住专利更新
      if (references.has(id) || (state?.changed && (record.source_basis!.texts?.[source] || record.source_basis!.comparison))) continue;
      const doc = docs.get(id);
      const found = anchor === 'description' ? doc?.description : doc?.claims.some((c) => String(c.claim_no) === anchor && c.kind !== 'deleted');
      if (!found) error(where, `${record.record_id} 的来源 ${source} 不存在；专利写“编号#权利要求号”或“编号#description”，其他来源先在 references 登记，再写“编号#章节或页码”`);
    }
    if (record.kind === 'structure') {
      const terms = mergedLibrary(library).vocabulary.structure_terms;
      const presences: Record<string, string> = {};
      for (const [given, presence] of Object.entries(record.structure_terms ?? {})) {
        const id = mergedId(library, given);
        if (presences[id] !== undefined && presences[id] !== presence) error(where, `${record.record_id} 的 ${given} 与 ${id} 是同一个零件，写的有无却不同`);
        presences[id] = presence;
      }
      for (const [id, presence] of Object.entries(presences)) {
        const term = terms.find((t) => t.id === id);
        if (!term) error(where, `${record.record_id} 的标准用语 ${id} 不存在`);
        else if (presence === 'no') {
          for (const part of narrowerTerms(term, terms)) {
            if (presences[part.id] === 'yes' || presences[part.id] === 'unclear') {
              error(where, `${record.record_id} 写了没有 ${id}，却写了有或须判断它所含的 ${part.id}`);
            }
          }
        }
      }
      for (const id of record.related_records) {
        const target = library.knowledge.find((k) => k.record.record_id === id);
        if (!target || target.record.kind === 'structure') error(where, `${record.record_id} 的相关记录 ${id} 不存在，或不是设计知识`);
      }
    }
  }
}
