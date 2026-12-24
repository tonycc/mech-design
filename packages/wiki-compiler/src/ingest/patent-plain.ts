// 从纯文本（TXT、PDF 或普通 HTML）解析单篇专利的权利要求与说明书

import type { PatentText } from '@mech-design/shared';
import { type NumberedClaim, parseClaimTree } from '../claim-tree-parser.ts';
import { looksEnglish, officeLanguageProblem } from '../original-text.ts';
import { kindOf, officeOf, pageLanguages } from '../patent-number.ts';

const CLAIMS_HEADING = /^(?:(?:what\s+is\s+claimed(?:\s+is)?|we\s+claim|i\s+claim|the\s+invention\s+claimed\s+is|claims?|patentansprüche|ansprüche|revendications?)\s*:?|(?:【\s*)?(?:权利\s*要求书?|權利\s*要求書?|申請\s*專利\s*範圍|特許\s*請求\s*の\s*範囲|請求\s*の\s*範囲|청구\s*범위|특허\s*청구\s*범위)(?:\s*】)?\s*[:：]?)$/iu;
const DESCRIPTION_HEADING = /^(?:(?:detailed\s+description(?:\s+of[\w\s-]+)?|description(?:\s+of[\w\s-]+)?|specification|technical\s+field|background(?:\s+of[\w\s-]+)?|summary(?:\s+of[\w\s-]+)?|beschreibung)\s*:?|(?:【\s*)?(?:说明\s*书|說明\s*書|技术\s*领域|技術\s*分野|发明\s*内容|具体\s*实施\s*方式|明細\s*書|発明の詳細な説明|발명의\s*설명|기술\s*분야)(?:\s*】)?\s*[:：]?)$/iu;
const OTHER_HEADING = /^(?:(?:abstract|brief\s+description\s+of[\w\s-]+|zusammenfassung|abrégé)\s*:?|(?:【\s*)?(?:摘要|要約|요약|附图\s*说明|図面の簡単な説明|도면의\s*간단한\s*설명)(?:\s*】)?\s*[:：]?)$/iu;

const CLAIMS_INLINE = /^(?:(?:what\s+is\s+claimed(?:\s+is)?|we\s+claim|i\s+claim|claims?|patentansprüche|ansprüche|revendications?)\s*[:：]|(?:【\s*)?(?:权利\s*要求书?|權利\s*要求書?|申請\s*專利\s*範圍|特許\s*請求\s*の\s*範囲|請求\s*の\s*範囲|청구\s*범위|특허\s*청구\s*범위)(?:\s*】)?\s*[:：])\s*(.+)$/iu;

const PAGE_NOISE = /^(?:[-—–]\s*\d+\s*[-—–]|page\s+\d+(?:\s+of\s+\d+)?|第\s*\d+\s*页(?:\s*共\s*\d+\s*页)?)$/iu;

/** 识别行首的权利要求编号（不支持小数如 1.5 mm） */
const CLAIM_START = /^(?:【\s*請求項\s*(\p{Nd}+)\s*】|\[\s*請求項\s*(\p{Nd}+)\s*\]|청구항\s*(\p{Nd}+)\s*[.．:：]?|claim\s+(\d+)\s*[.:：]?|(\p{Nd}+)\s*[.．、)](?!\p{Nd}))\s*(.*)$/iu;

function detectLanguage(office: string, sample: string): string {
  const langs = pageLanguages(office + '0000');
  if (langs.length === 2 && langs[0] !== 'en') return langs[0]!;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sample)) return 'ja';
  if (/[\p{Script=Hangul}]/u.test(sample)) return 'ko';
  if (/[\p{Script=Han}]/u.test(sample)) return 'zh';
  if (/\b(?:Anspruch|Ansprüche|dadurch\s+gekennzeichnet|aufweisend|wobei)\b/iu.test(sample)) return 'de';
  if (/\b(?:revendication|caractérisé|comprenant)\b/iu.test(sample)) return 'fr';
  return langs[0] ?? 'en';
}

function parseClaimsBlock(lines: readonly string[]): NumberedClaim[] {
  const claims: { claim_no: number; parts: string[] }[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || PAGE_NOISE.test(line)) continue;
    const match = CLAIM_START.exec(line);
    if (match) {
      const digits = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5])!.normalize('NFKC');
      const no = Number(digits);
      const rest = (match[6] ?? '').trim();
      const prev = claims.at(-1)?.claim_no ?? 0;
      // 首个编号允许 >= 1，后续编号须大于前一条且跨度合理，避免正文中偶发序号误拆
      if (no >= 1 && (claims.length === 0 ? no <= 20 : no > prev && no <= prev + 20)) {
        claims.push({ claim_no: no, parts: rest ? [rest] : [] });
        continue;
      }
    }
    if (claims.length) claims.at(-1)!.parts.push(line);
  }
  return claims.map(({ claim_no, parts }) => ({
    claim_no,
    text: parts.join(' ').replace(/\s+/gu, ' ').trim(),
  }));
}

export interface PlainPatentResult {
  text: PatentText;
  title: string | undefined;
  language: string;
  outcome: 'complete' | 'no_description' | 'failed';
  problems: string[];
}

/** 解析纯文本专利原件，复用代码级权利要求引用树和原文语种校验 */
export function parsePlainPatent(rawText: string, docId: string, publication: string): PlainPatentResult {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  let mode: 'preamble' | 'claims' | 'description' | 'other' = 'preamble';
  const preamble: string[] = [];
  const claimLines: string[] = [];
  const descLines: string[] = [];
  let sawHeading = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && CLAIMS_HEADING.test(trimmed)) {
      mode = 'claims';
      sawHeading = true;
      continue;
    }
    const inlineClaims = trimmed ? CLAIMS_INLINE.exec(trimmed) : null;
    if (inlineClaims) {
      mode = 'claims';
      sawHeading = true;
      claimLines.push(inlineClaims[1]!);
      continue;
    }
    if (trimmed && DESCRIPTION_HEADING.test(trimmed)) {
      mode = 'description';
      sawHeading = true;
      continue;
    }
    if (trimmed && OTHER_HEADING.test(trimmed)) {
      mode = 'other';
      sawHeading = true;
      continue;
    }
    if (mode === 'claims') claimLines.push(line);
    else if (mode === 'description') descLines.push(line);
    else if (mode === 'preamble') preamble.push(line);
  }

  // 没有写区段标题，或只有摘要/说明书标题未标出权利要求区段时，尝试从非说明书行解析
  const sourceClaimLines = claimLines.length ? claimLines : sawHeading ? preamble : lines;
  const numbered = parseClaimsBlock(sourceClaimLines);
  const tree = parseClaimTree(numbered);
  const problems: string[] = [...tree.problems];
  const isDesign = kindOf(publication).startsWith('S');

  if (!numbered.length && !isDesign) problems.push('原件里没有识别出权利要求');

  const description = descLines
    .map((l) => l.trim())
    .filter((l) => l && !PAGE_NOISE.test(l))
    .join('\n')
    .trim();

  const office = officeOf(publication);
  const live = tree.claims.filter((c) => c.kind !== 'deleted');
  const claimsContent = live.map((c) => c.text).join('\n');

  let claimsBad = false;
  let descBad = false;
  const claimsLangProblem = officeLanguageProblem(claimsContent, office);
  if (claimsLangProblem) {
    problems.push(`权利要求${claimsLangProblem}，须用该国原文，不得用机器翻译`);
    claimsBad = true;
  } else {
    for (const c of live) {
      const p = officeLanguageProblem(c.text, office) ?? (!looksEnglish(claimsContent) && looksEnglish(c.text) ? '像是英文译本' : undefined);
      if (p) {
        problems.push(`权利要求 ${c.claim_no} ${p}，须用该国原文，不得用机器翻译`);
        claimsBad = true;
      }
    }
  }

  let keptDescription = description;
  if (!description && !isDesign) {
    problems.push('原件里没有说明书');
    descBad = true;
  } else if (description) {
    const descLangProblem = officeLanguageProblem(description, office);
    if (descLangProblem) {
      problems.push(`说明书${descLangProblem}，须用该国原文，不得用机器翻译`);
      keptDescription = '';
      descBad = true;
    }
  }

  const language = detectLanguage(office, claimsContent || keptDescription);
  const titleLine = preamble
    .map((l) => l.trim())
    .find((l) => l.length >= 2 && l.length <= 120 && !CLAIM_START.test(l) && !PAGE_NOISE.test(l) && l.toUpperCase() !== publication);

  const failed = (!numbered.length && !isDesign) || tree.problems.length > 0 || claimsBad;
  const outcome: PlainPatentResult['outcome'] = failed ? 'failed' : descBad ? 'no_description' : 'complete';
  const text: PatentText = {
    doc_id: docId,
    publication,
    claims: tree.claims,
    description: keptDescription,
    ...(outcome === 'no_description' ? { description_incomplete: true } : {}),
  };

  return { text, title: titleLine, language, outcome, problems };
}
