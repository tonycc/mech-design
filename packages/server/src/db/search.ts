import { compactNumber, excerpt, LIGHT_ORDER, narrowerTerms, normalizeSearch, searchText, type SearchWord, searchWords, type StructureTerm, termLabel } from '@mech-design/shared';
import { and, eq, getTableColumns, inArray, ne, or, type SQL, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { type Db, UserError } from './client.ts';
import { checkCountries, findGaps } from './coverage.ts';
import { loadCustomerChecks } from './customer.ts';
import { inUse } from './overrides.ts';
import { designKnowledge, domainVocabularies, patentClaims, patentDocuments, patentRights } from './schema.ts';
import { snapshot } from './snapshot.ts';
import { describeSources } from './sources.ts';

export interface SearchQuery {
  text: string;
  /** 生产地和销售地。只用来列出未覆盖的部位，不筛掉其他国家的专利 */
  countries: string[];
  /** 判断采集记录是否过期的日期，格式 YYYY-MM-DD */
  on: string;
}

export interface Hit {
  word: string;
  in: 'number' | 'title' | 'symptom' | 'claim' | 'description';
  claimNo?: number;
  /** 原文或译述里就有这个词；否则是按标准用语找到的 */
  direct: boolean;
}

const names = (t: StructureTerm) => [t.name, ...t.synonyms, ...t.includes];

/** 查询词出现在某条用语的任一叫法或所含零件里，就连同该用语的全部叫法一起查；所含零件本身也是用语的，逐层往下展开 */
function expand({ word, same }: SearchWord, terms: StructureTerm[]) {
  // 简称只用来找到用语，不拿去查原文：“垫片”这样的短词会带出不相干的专利
  const named = terms.filter((t) => [...names(t), ...(t.short_name ? [t.short_name] : [])].some((n) => normalizeSearch(n).includes(word)));
  const matched = new Set(named.flatMap((t) => [t, ...narrowerTerms(t, terms)]));
  const own = [word, ...same];
  return { word, own, terms: [...matched], variants: [...new Set([...own, ...[...matched].flatMap(names).map(normalizeSearch)])] };
}

/** 每个查询词的全部写法，供不在库里建索引的内容使用 */
export function wordVariants(text: string, terms: StructureTerm[]): string[][] {
  const words = searchWords(text);
  if (!words.length) throw new UserError('请输入要查找的词');
  return words.map((w) => expand(w, terms).variants);
}

export const matches = (column: PgColumn, variants: string[]): SQL<boolean> => sql`${column} &@| ${sql.param(variants)}::text[]`;

/**
 * 在所有品类的专利和设计知识里搜索，多个词须全部命中（专利以家族为单位，可以分别命中不同国家的文本）。
 * 家族任一件命中就整个取出，hits 为空的是同族其他成员；按灯号排序，白灯也列出，排在最后。不截断。
 * uncovered 是所有品类未覆盖的“部位 × 国家”；没给国家时为 null，表示无法判断，不是没有缺口。
 */
export async function searchLibrary(db: Db, { text, countries, on }: SearchQuery) {
  const words = searchWords(text);
  if (!words.length) throw new UserError('请输入要查找的词');
  checkCountries(countries);
  return snapshot(db, async (tx) => {
    const vocabularies = await tx.select().from(domainVocabularies).orderBy(domainVocabularies.domainId);
    if (!vocabularies.length) throw new UserError('知识库还没有导入，请重新启动门户');
    const expanded = words.map((w) => expand(w, vocabularies.flatMap((v) => v.structureTerms)));

    const symptoms = vocabularies.flatMap((v) => v.symptomTags);
    const symptomName = new Map(symptoms.map((s) => [s.id, s.name]));
    const hits = new Map<string, Hit[]>();
    const add = (docId: string, hit: Hit) => hits.set(docId, [...(hits.get(docId) ?? []), hit]);
    let families: Set<string> | undefined;
    let knowledge: Map<string, boolean> | undefined;
    for (const { word, own, terms, variants } of expanded) {
      const documents = await tx
        .select({
          docId: patentDocuments.docId, familyId: patentDocuments.familyId, title: patentDocuments.title,
          assignee: patentDocuments.assigneeOrAuthor, symptoms: patentDocuments.symptomTags, publications: patentDocuments.publications, direct: matches(patentDocuments.searchText, own),
        })
        .from(patentDocuments)
        .where(matches(patentDocuments.searchText, variants));
      for (const d of documents) {
        const within = (parts: string[]) => (d.direct ? own : variants).some((v) => searchText(parts).includes(v));
        const numbers = [d.docId, ...d.publications];
        const place = within(numbers.flatMap((n) => [n, compactNumber(n)])) ? 'number' : within([d.title, d.assignee]) ? 'title' : within(d.symptoms.flatMap((id) => symptomName.get(id) ?? [])) ? 'symptom' : 'description';
        add(d.docId, { word, in: place, direct: d.direct });
      }
      const claims = await tx
        .select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, familyId: patentDocuments.familyId, direct: matches(patentClaims.searchText, own) })
        .from(patentClaims)
        .innerJoin(patentDocuments, eq(patentDocuments.docId, patentClaims.docId))
        .where(
          and(
            ne(patentClaims.kind, 'deleted'),
            or(matches(patentClaims.searchText, variants), ...terms.map((t) => sql`${patentClaims.elements} @> ${JSON.stringify([{ structure_terms: [t.id] }])}::jsonb`)),
          ),
        )
        .orderBy(patentClaims.docId, patentClaims.claimNo);
      for (const c of claims) add(c.docId, { word, in: 'claim', claimNo: c.claimNo, direct: c.direct });
      const found = new Set([...documents, ...claims].map((r) => r.familyId));
      families = families ? new Set([...families].filter((f) => found.has(f))) : found;

      const records = await tx
        .select({ id: designKnowledge.recordId, direct: matches(designKnowledge.searchText, own) })
        .from(designKnowledge)
        .where(and(inUse, or(matches(designKnowledge.searchText, variants), ...terms.map((t) => sql`${designKnowledge.structureTerms} ->> ${t.id}::text in ('yes', 'unclear')`))));
      const before = knowledge;
      knowledge = new Map(records.filter((r) => !before || before.has(r.id)).map((r) => [r.id, r.direct && (before?.get(r.id) ?? true)]));
    }

    // 长词在前，高亮时先认整词
    const highlight = [...new Set(expanded.flatMap((e) => e.variants))].sort((a, b) => b.length - a.length);
    const patents = await findFamilies([...(families ?? [])]);
    const { searchText: _, ...columns } = getTableColumns(designKnowledge);
    const ids = knowledge ?? new Map<string, boolean>();
    const found = ids.size ? await tx.select(columns).from(designKnowledge).where(inArray(designKnowledge.recordId, [...ids.keys()])).orderBy(designKnowledge.recordId) : [];
    const records = found.sort((a, b) => Number(ids.get(b.recordId)) - Number(ids.get(a.recordId)));
    return {
      /** 命中的全部写法，用来高亮 */
      highlight,
      /** 除输入的词以外，同时查找的标准用语 */
      terms: [...new Map(expanded.flatMap((e) => e.terms.filter((t) => normalizeSearch(t.name) !== e.word)).map((t) => [t.id, { ...t, name: termLabel(t) }])).values()],
      families: patents,
      knowledge: await describeSources(tx, records.filter((k) => k.kind !== 'structure')),
      /** 结构方案单列；所查用语写明有（yes）或须判断（unclear）的也算命中，是哪一种看 structureTerms */
      structures: records.filter((k) => k.kind === 'structure'),
      symptoms: symptoms.filter((s) => expanded.every((e) => e.own.some((w) => normalizeSearch(s.name).includes(w)))),
      uncovered: countries.length
        ? await findGaps(tx, vocabularies.map((v) => ({ domain: v.domainId, slots: v.componentSlots })), countries, on)
        : null,
    };

    /** 每件命中的专利取一处最能说明问题的原文：专利号、权利要求、说明书依次取；原文里截不出时只给位置 */
    async function findExcerpts(documents: { docId: string; publications: string[] }[]) {
      const best = new Map(
        documents.flatMap((d) => {
          const own = hits.get(d.docId) ?? [];
          const hit = own.find((h) => h.in === 'number') ?? own.find((h) => h.in === 'claim' && h.direct) ?? own.find((h) => h.in === 'claim') ?? own.find((h) => h.in === 'description');
          return hit ? [[d.docId, hit] as const] : [];
        }),
      );
      const of = (place: Hit['in']) => [...best].filter(([, h]) => h.in === place).map(([id]) => id);
      const claims = of('claim').length
        ? await tx.select({ docId: patentClaims.docId, claimNo: patentClaims.claimNo, text: patentClaims.text, elements: patentClaims.elements }).from(patentClaims).where(inArray(patentClaims.docId, of('claim')))
        : [];
      const descriptions = of('description').length
        ? await tx.select({ docId: patentDocuments.docId, text: patentDocuments.description }).from(patentDocuments).where(inArray(patentDocuments.docId, of('description')))
        : [];
      return new Map(
        documents.flatMap(({ docId, publications }) => {
          const hit = best.get(docId);
          if (!hit) return [];
          let text: string | null = null;
          if (hit.in === 'number') text = publications.join('、');
          if (hit.in === 'description') text = excerpt(descriptions.find((d) => d.docId === docId)?.text ?? '', highlight);
          if (hit.in === 'claim') {
            const claim = claims.find((c) => c.docId === docId && c.claimNo === hit.claimNo);
            const ids = new Set(expanded.flatMap((e) => e.terms.map((t) => t.id)));
            const parts = [...(claim?.elements ?? []).map((e) => e.feature), claim?.text ?? ''];
            text = parts.map((p) => excerpt(p, highlight)).find((p) => p !== null) ?? claim?.elements?.find((e) => e.structure_terms.some((t) => ids.has(t)))?.feature ?? null;
          }
          return [[docId, { in: hit.in, claimNo: hit.claimNo ?? null, text }] as const];
        }),
      );
    }

    async function findFamilies(familyIds: string[]) {
      if (!familyIds.length) return [];
      const { description: _d, searchText: _s, ...fields } = getTableColumns(patentDocuments);
      const documents = await tx.select(fields).from(patentDocuments).where(inArray(patentDocuments.familyId, familyIds)).orderBy(patentDocuments.country, patentDocuments.docId);
      const rights = await tx
        .select()
        .from(patentRights)
        .where(inArray(patentRights.docId, documents.map((d) => d.docId)))
        .orderBy(patentRights.country);
      const checks = await loadCustomerChecks(tx);
      const rank = (rows: { light: keyof typeof LIGHT_ORDER }[]) => Math.min(...rows.map((r) => LIGHT_ORDER[r.light]));
      const excerpts = await findExcerpts(documents);
      const members = documents.map((patent) => ({
        patent,
        excerpt: excerpts.get(patent.docId) ?? null,
        rights: rights
          .filter((r) => r.docId === patent.docId)
          .map((right) => ({ right, ...checks.light(patent, right) }))
          .sort((a, b) => LIGHT_ORDER[a.light] - LIGHT_ORDER[b.light]),
        hits: hits.get(patent.docId) ?? [],
      }));
      return familyIds
        .map((familyId) => {
          const own = members.filter((m) => m.patent.familyId === familyId).sort((a, b) => rank(a.rights) - rank(b.rights));
          const { title, assigneeOrAuthor } = own[0]!.patent;
          return { familyId, title, assigneeOrAuthor, patents: own };
        })
        .sort((a, b) => {
          // 同一灯号内，每个词都直接出现的排在按标准用语找到的前面
          const light = (f: typeof a) => rank(f.patents.flatMap((p) => p.rights));
          const indirect = (f: typeof a) => words.filter(({ word: w }) => !f.patents.some((p) => p.hits.some((h) => h.word === w && h.direct))).length;
          return light(a) - light(b) || indirect(a) - indirect(b) || (a.familyId < b.familyId ? -1 : 1);
        });
    }
  });
}
