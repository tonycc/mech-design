// 上传文件（论文、标准、手册、厂商资料与专利原件），保存原件并接入处理流程

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  attachUploadJob, BusyError, clearUnplaced, type Db, enqueueDocument, enqueueManualJob, findUploadBySha256, findUploadByUrl, getUpload, holdUnplaced, insertUpload, listUnregistered, listUploadRefIds, lockDomains, lockUploadUrl, markRegistered, patentSources, settlePending, sourcesReady, type UploadedFile, UserError,
} from '@mech-design/server';
import { formatFromName, isDocumentKind, type KnowledgeFile, type ReferenceRecord, UPLOAD_MAX_BYTES, type UploadCreate, type UploadFormat } from '@mech-design/shared';
import { parse, stringify } from 'yaml';
import { withRecords } from '../commit-records.ts';
import { type Crawl, crawlFamily, type GetPage, type Member, readText } from '../crawler.ts';
import { byTitle, type Changes, planFamily, readGood, type Target, tryChanges, write, writeFamily } from '../family-records.ts';
import { checkRequest, type FetchOptions, type HeldJob, localToday, newlyFetched, placeNewFamily, rawDirOf, storer } from '../fetch-family.ts';
import { COMMON, type Family, type Library, readLibrary } from '../library.ts';
import { cleanNumber, docIdOf, notMember, pageLanguages } from '../patent-number.ts';
import { readPageFacts } from '../patent-page.ts';
import { pageFetcher, writeWhole } from '../sources/page-fetcher.ts';
import { importLibrary } from '../sync-index.ts';
import { extractText, verifyFileBytes } from './extract-text.ts';
import { parsePlainPatent } from './patent-plain.ts';

const packageDir = (domain: string) => (domain === COMMON ? COMMON : `domains/${domain}`);

function decodeBase64(raw: string): Buffer {
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new UserError('上传的文件内容编码不正确');
  }
  const estimated = Math.floor((cleaned.length * 3) / 4);
  if (estimated > UPLOAD_MAX_BYTES + 4) {
    throw new UserError(`文件超过 ${Math.round(UPLOAD_MAX_BYTES / 1024 / 1024)} MB 上限`);
  }
  return Buffer.from(cleaned, 'base64');
}

function nextRefId(existing: Iterable<string>): string {
  let max = 0;
  for (const id of existing) {
    const m = /^REF-(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `REF-${String(max + 1).padStart(3, '0')}`;
}

function appendReference(root: string, domain: string, ref: ReferenceRecord): Changes {
  const rel = `${packageDir(domain)}/records/knowledge/references.yaml`;
  const full = join(root, rel);
  const existing = existsSync(full) ? (parse(readFileSync(full, 'utf8')) as Partial<KnowledgeFile> | null) : null;
  const content: KnowledgeFile = {
    references: [...(existing?.references ?? []), ref],
    knowledge: existing?.knowledge ?? [],
  };
  return new Map([[rel, stringify(content, { lineWidth: 0 })]]);
}

function findFamilyByNumber(library: Library, publication: string): Family | undefined {
  return library.families.find((f) => f.patents.some(({ record }) => record.publications.includes(publication) || record.doc_id === publication));
}

interface PgError { code?: string; constraint?: string }
/** 违反了哪条唯一约束；不是这类错误时为 undefined */
function violated(e: unknown): string | undefined {
  const error = e as (PgError & { cause?: PgError }) | undefined;
  return (error?.code ?? error?.cause?.code) === '23505' ? (error?.constraint ?? error?.cause?.constraint ?? '') : undefined;
}
/** 出处编号被同时上传的另一份占用 */
const isTaken = (e: unknown) => violated(e) === 'uploaded_files_ref_id_unique';

export interface UploadResult {
  upload: UploadedFile;
  jobId: number | null;
}

/** 抓取锁被占用时最多等多久。同时上传的几份依次保存 */
const WAIT_MS = 10_000;
/** 能先存下、以后再登记的，不必等这么久 */
const SHORT_WAIT_MS = 3_000;

/** 上传文件或登记非专利出处。同一文件按 SHA-256 去重；非专利登记出处立即发布，记录正被占用时先存下、由后台登记，其中论文、标准和手册排队拆成单条结论；专利原件排队走专利流程 */
export async function uploadFile(
  { db, root, runsJobs, waitMs = runsJobs ? SHORT_WAIT_MS : WAIT_MS }: { db: Db; root: string; runsJobs: boolean; waitMs?: number },
  input: UploadCreate,
): Promise<UploadResult> {
  const linkOnly = input.kind === 'product_literature' && !input.fileName && !input.contentBase64 && Boolean(input.url);
  let format: UploadFormat | null = null;
  let bytes: Buffer | null = null;
  let sha256: string | null = null;

  if (!linkOnly) {
    format = formatFromName(input.fileName ?? '');
    if (!format) throw new UserError('不支持这种文件格式，只支持 PDF、HTML 和 TXT');
    bytes = decodeBase64(input.contentBase64 ?? '');
    verifyFileBytes(format, bytes);
    sha256 = createHash('sha256').update(bytes).digest('hex');
    const duplicate = await findUploadBySha256(db, sha256);
    if (duplicate) {
      throw new UserError(`已有同一文件（${duplicate.fileName ?? duplicate.title}），没有重复上传`);
    }
  } else {
    const duplicate = await findUploadByUrl(db, input.url!);
    if (duplicate) throw new UserError(`这个链接已经登记过（${duplicate.title}），没有重复登记`);
  }

  if (input.kind === 'patent') {
    if (!runsJobs) throw new UserError('这里不运行任务，请用 pnpm dev 启动门户，不加 --demo');
    const publication = cleanNumber(input.publication ?? '');
    if (!publication) throw new UserError(`“${input.publication}”不像公开号。请填写带国家代码的公开号，如 US1234567B2`);
    const excluded = notMember(publication);
    if (excluded) throw new UserError(`${publication} 不能作为专利原件导入：${excluded.reason}`);

    const library = readLibrary(root);
    const vocabulary = input.domain === COMMON ? undefined : library.vocabularies.get(input.domain);
    if (!vocabulary) throw new UserError(`没有品类 ${input.domain}`);
    const wrongSlots = input.slots.filter((s) => !vocabulary.slots.has(s));
    if (wrongSlots.length) throw new UserError(`${input.domain} 没有部位 ${wrongSlots.join('、')}`);

    const existingFamily = findFamilyByNumber(library, publication);
    if (existingFamily && existingFamily.packageId !== COMMON && existingFamily.packageId !== input.domain) {
      const existingName = library.vocabularies.get(existingFamily.packageId)?.name ?? existingFamily.packageId;
      throw new UserError(`${publication} 已在品类“${existingName}”中，请选择该品类`);
    }

    const packageId = existingFamily?.packageId ?? input.domain;
    let writtenAbs: string | null = null;

    try {
      const created = await db.transaction(async (tx) => {
        await lockDomains(tx, 'using');
        checkRequest(root, publication, { domain: input.domain, slots: input.slots });
        const upload = await insertUpload(tx, {
          refId: null,
          domainId: packageId,
          kind: 'patent',
          fileName: input.fileName ?? null,
          format,
          path: null,
          sha256,
          publication,
          title: publication,
          authorOrPublisher: null,
          edition: null,
          url: input.url || null,
          jobId: null,
        });
        const { id: jobId } = await enqueueManualJob(tx, 'upload', publication, {
          domain: packageId,
          ...(input.slots.length ? { slots: input.slots } : {}),
          uploadId: upload.id,
        });
        // 以自增 upload.id 命名，避免并发上传互相覆盖或误删已入库原件
        const rawRel = `${rawDirOf(packageId)}/${publication}.upload.${upload.id}.${sha256!.slice(0, 8)}.${format}`;
        const rawAbs = join(root, rawRel);
        await attachUploadJob(tx, upload.id, jobId, rawRel);
        writeWhole(rawAbs, bytes!);
        writtenAbs = rawAbs;
        return { upload: { ...upload, path: rawRel, jobId }, jobId };
      });
      return created;
    } catch (e) {
      if (writtenAbs) rmSync(writtenAbs, { force: true });
      const constraint = violated(e);
      if (constraint !== undefined) {
        if (constraint === 'ingest_jobs_open') throw new UserError(`${publication} 已在排队或处理中，请等它结束后再上传`);
        throw new UserError('已有同一文件，没有重复上传');
      }
      throw e;
    }
  }

  // 非专利文件或链接：登记出处到 records/knowledge/references.yaml 并立即发布
  const file: NewFile = { input, format, bytes, sha256 };
  for (let tries = 1; ; tries++) {
    try {
      return await registerNow({ db, root, runsJobs, waitMs }, file).catch((e: unknown) => {
        // 抓取和拆解要占用几分钟。不运行任务的门户没有后台来登记，只能请人稍后再试
        if (e instanceof BusyError && runsJobs) return holdUpload({ db, root }, file);
        throw e;
      });
    } catch (e) {
      if (isTaken(e) && tries < 5) continue;
      if (violated(e) !== undefined) throw new UserError('已有同一文件，没有重复上传');
      throw e;
    }
  }
}

interface NewFile { input: UploadCreate; format: UploadFormat | null; bytes: Buffer | null; sha256: string | null }

async function refuseDuplicate(db: Parameters<typeof findUploadByUrl>[0], { input, sha256 }: Pick<NewFile, 'input' | 'sha256'>): Promise<void> {
  if (sha256) {
    const duplicate = await findUploadBySha256(db, sha256);
    if (duplicate) throw new UserError(`已有同一文件（${duplicate.fileName ?? duplicate.title}），没有重复上传`);
  } else {
    const duplicate = await findUploadByUrl(db, input.url!);
    if (duplicate) throw new UserError(`这个链接已经登记过（${duplicate.title}），没有重复登记`);
  }
}

const newRefId = async (db: Db, library: Library) => nextRefId(new Set([...library.references.map((r) => r.record.ref_id), ...(await listUploadRefIds(db))]));

const referenceOf = (refId: string, x: Pick<UploadedFile, 'kind' | 'title' | 'authorOrPublisher' | 'edition' | 'url'>): ReferenceRecord => ({
  ref_id: refId, kind: x.kind as ReferenceRecord['kind'], title: x.title, author_or_publisher: x.authorOrPublisher!, edition: x.edition!, ...(x.url ? { url: x.url } : {}),
});

/** 存下上传记录和原件，论文、标准和手册排上处理的任务。先占住编号再写原件，不会盖掉同时上传的另一份；事务没有成功的由 discard 删掉原件 */
function storeUpload({ db, root }: { db: Db; root: string }, { input, format, bytes, sha256 }: NewFile, refId: string, more: { registered: boolean; runsJobs: boolean; check?: () => void }) {
  const path = bytes && format ? `${packageDir(input.domain)}/raw/documents/${refId}.${format}` : null;
  let wrote = false;
  const discard = () => { if (wrote) rmSync(join(root, path!), { force: true }); };
  const save = () => db.transaction(async (tx) => {
    await lockDomains(tx, 'using');
    more.check?.();
    // 占用期间的上传不排队，同时登记同一链接的在这里错开；文件由库里的唯一约束拦下
    if (!sha256) {
      await lockUploadUrl(tx, input.url!);
      await refuseDuplicate(tx, { input, sha256 });
    }
    const created = await insertUpload(tx, {
      refId, domainId: input.domain, kind: input.kind, fileName: input.fileName ?? null, format, path, sha256, publication: null,
      title: input.title!, authorOrPublisher: input.authorOrPublisher!, edition: input.edition!, url: input.url || null, jobId: null, registered: more.registered,
    });
    if (path && bytes) {
      wrote = true;
      writeWhole(join(root, path), bytes);
    }
    return more.runsJobs && path && isDocumentKind(input.kind) ? { ...created, jobId: await enqueueDocument(tx, { id: created.id, refId }) } : created;
  });
  return { save, discard };
}

const registerNow = ({ db, root, runsJobs, waitMs }: { db: Db; root: string; runsJobs: boolean; waitMs: number }, file: NewFile): Promise<UploadResult> =>
  withRecords({ db, root }, async (alive) => {
    const { input } = file;
    const library = readGood(root);
    if (!library.vocabularies.has(input.domain)) throw new UserError(`没有品类 ${input.domain}`);
    await refuseDuplicate(db, file);
    const refId = await newRefId(db, library);
    const changes = appendReference(root, input.domain, referenceOf(refId, { kind: input.kind, title: input.title!, authorOrPublisher: input.authorOrPublisher!, edition: input.edition!, url: input.url ?? null }));
    const errors = tryChanges(root, changes);
    if (errors.length) {
      throw new UserError(`出处校验不通过，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
    }

    const refAbs = join(root, `${packageDir(input.domain)}/records/knowledge/references.yaml`);
    const beforeRef = existsSync(refAbs) ? readFileSync(refAbs, 'utf8') : null;
    const { save, discard } = storeUpload({ db, root }, file, refId, { registered: true, runsJobs });

    alive();
    let upload: UploadedFile;
    let wroteRef = false;
    try {
      write(root, changes);
      wroteRef = true;
      upload = await save();
    } catch (e) {
      if (wroteRef) {
        if (beforeRef === null) rmSync(refAbs, { force: true });
        else writeWhole(refAbs, beforeRef);
      }
      discard();
      throw e;
    }

    try {
      await importLibrary(db, readLibrary(root));
    } catch (e) {
      console.error(e);
      throw new UserError('文件与出处已保存，但未能发布到门户。请排除报错后运行 pnpm records:import');
    }
    return { upload, jobId: upload.jobId };
  }, waitMs);

/** 记录正被抓取或拆解占用：先存下原件并排上任务，出处由后台登记 */
async function holdUpload({ db, root }: { db: Db; root: string }, file: NewFile): Promise<UploadResult> {
  await refuseDuplicate(db, file);
  const mustExist = () => { if (!readLibrary(root).vocabularies.has(file.input.domain)) throw new UserError(`没有品类 ${file.input.domain}`); };
  const { save, discard } = storeUpload({ db, root }, file, await newRefId(db, readLibrary(root)), { registered: false, runsJobs: true, check: mustExist });
  try {
    const upload = await save();
    return { upload, jobId: upload.jobId };
  } catch (e) {
    discard();
    throw e;
  }
}

/** 登记抓取期间上传的出处并发布。发布以后才算登记好，中断的下次接着做；一份不合格的不影响其余。返回登记了几份 */
export async function registerUploads(place: { db: Db; root: string }, onRegister?: () => void): Promise<number> {
  const { db, root } = place;
  if (!(await listUnregistered(db)).length) return 0;
  return withRecords(place, async (alive) => {
    const known = new Map(readGood(root).references.map((r) => [r.record.ref_id, r.record]));
    const done: number[] = [];
    const problems: string[] = [];
    for (const x of await listUnregistered(db)) {
      const name = `${x.refId}（${x.title}）`;
      const reference = referenceOf(x.refId!, x);
      const same = known.get(x.refId!);
      if (same) {
        // 上次写入以后、发布以前中断的，出处已在文件里；人另外写了一条同编号的，不能当作这一份
        if ((Object.keys({ ...same, ...reference }) as (keyof ReferenceRecord)[]).every((k) => same[k] === reference[k])) done.push(x.id);
        else problems.push(`${name}的编号已被另一条出处占用，没有登记。请把 references.yaml 里那条后加的出处改用别的编号`);
        continue;
      }
      if (!readLibrary(root).vocabularies.has(x.domainId)) {
        problems.push(`${name}没有登记：没有品类 ${x.domainId}`);
        continue;
      }
      const changes = appendReference(root, x.domainId, reference);
      const errors = tryChanges(root, changes);
      if (errors.length) {
        problems.push(`${name}的出处校验不通过，没有登记：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
        continue;
      }
      alive();
      write(root, changes);
      done.push(x.id);
    }
    if (done.length) {
      await importLibrary(db, readLibrary(root));
      await markRegistered(db, done);
      onRegister?.();
    }
    if (problems.length) throw new UserError(problems.join('\n'));
    return done.length;
  });
}

export interface IngestUploadResult {
  state: 'done' | 'unplaced';
  familyId: string;
  notes: string[];
  fetched: string[];
}

/** 运行上传专利原件的解析与写入步骤：库里已有的补齐原文，新专利按专利流程建档并标注部位 */
export async function ingestUploadedPatent(
  uploadId: number,
  options: FetchOptions,
  place: { domain?: string; slots?: string[] },
  { job, alive }: HeldJob,
): Promise<IngestUploadResult> {
  const { db, root, onMember, onWrite, onPlace, split } = options;
  const file = await getUpload(db, uploadId);
  if (!file || file.kind !== 'patent' || !file.publication || !file.path || !file.format) {
    throw new UserError('找不到上传的专利原件记录');
  }
  const abs = join(root, file.path);
  if (!existsSync(abs)) throw new UserError(`找不到已保存的原件文件：${file.path}`);

  const publication = file.publication;
  const bytes = readFileSync(abs);
  const library = readGood(root);
  const existingFamily = findFamilyByNumber(library, publication);
  const packageId = existingFamily?.packageId ?? place.domain ?? file.domainId;
  const slots = place.slots ?? [];
  const defaultUrl = file.url ?? `https://patents.google.com/patent/${publication}`;

  const notes: string[] = [];
  let crawl: Crawl;
  let crawledOnline = false;

  // 尝试把 HTML 当作 Google Patents 专利页解析
  let parsedAsPatentPage = false;
  if (file.format === 'html') {
    const html = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    const facts = readPageFacts(html);
    if (facts.publication) {
      parsedAsPatentPage = true;
      const pagePub = cleanNumber(facts.publication);
      if (pagePub !== publication) {
        throw new UserError(`原件是 ${facts.publication}，不是 ${publication}`);
      }
      const docId = docIdOf(facts.application ?? publication);
      const parsed = readText(html, docId, publication);
      if (parsed.outcome === 'failed' || parsed.outcome === 'not_fetched') {
        throw new UserError(`上传的专利页解析未通过：${parsed.problems.join('；') || '缺少原文'}`);
      }
      const uploadedPage = { html, url: defaultUrl, rawFile: file.path };

      if (!existingFamily && (await sourcesReady(db))) {
        // 新家族且有启用数据源：用上传页作种子继续抓取同族其余成员
        const online = pageFetcher({
          db, root, jobId: job.id, sources: await patentSources(db), since: job.since, pretendMissing: new Set(options.pretendMissing ?? []), ...options.tools, rawDir: rawDirOf(packageId),
        });
        const getPage: GetPage = async (pub, lang, source) => {
          alive();
          if (pub === publication && source === 0) return uploadedPage;
          return online(pub, lang, source);
        };
        const stored = new Map(library.families.flatMap((f) => f.patents).flatMap(({ record }) => record.publications.map((p) => [p, { docId: record.doc_id, publications: record.publications }] as const)));
        crawl = await crawlFamily(publication, getPage, { stored, ...(onMember ? { onMember } : {}) });
        crawledOnline = true;
      } else {
        if (!existingFamily) notes.push('数据源未启用，仅导入上传的这一件专利');
        const listed = facts.publications.map((r) => r.publication).filter((p): p is string => Boolean(p && !notMember(p)));
        const lang = pageLanguages(publication).length === 2 ? pageLanguages(publication)[0]! : (facts.language ?? pageLanguages(publication)[0]!);
        const member: Member = {
          docId,
          publications: [...new Set([publication, ...listed])],
          effective: publication,
          outcome: parsed.outcome,
          text: parsed.text && { ...parsed.text, doc_id: docId },
          language: lang,
          page: uploadedPage,
          facts,
          url: defaultUrl,
          problems: parsed.problems,
          transient: false,
        };
        onMember?.(member);
        crawl = { seed: member, members: [member], excluded: [], sharedPriority: [], misplaced: [], relations: new Map() };
      }
    }
  }

  if (!parsedAsPatentPage) {
    const { text } = await extractText(file.format, bytes);
    if (!text.trim()) {
      throw new UserError(file.format === 'pdf' ? '这份 PDF 没有可提取的文字，可能是扫描件' : '文件里没有可读取的文字');
    }
    const parsed = parsePlainPatent(text, publication, publication);
    if (parsed.outcome === 'failed') {
      throw new UserError(`专利原件解析未通过：${parsed.problems.join('；')}`);
    }
    const member: Member = {
      docId: publication,
      publications: [publication],
      effective: publication,
      outcome: parsed.outcome,
      text: parsed.text,
      language: parsed.language,
      page: { html: '', url: defaultUrl, rawFile: file.path },
      facts: parsed.title
        ? {
            publication, application: undefined, title: parsed.title, assignee: undefined, status: undefined, expiration: undefined,
            language: parsed.language, publications: [], family: [], parents: [], children: [], priorities: [], others: [],
          }
        : undefined,
      url: defaultUrl,
      problems: parsed.problems,
      transient: false,
    };
    onMember?.(member);
    crawl = { seed: member, members: [member], excluded: [], sharedPriority: [], misplaced: [], relations: new Map() };
  }

  const same = library.families.filter((f) =>
    f.patents.some(({ record }) => crawl!.members.some((m) => record.doc_id === m.docId || record.publications.some((p) => m.publications.includes(p)))),
  );
  if (same.length > 1) throw new UserError(`这个家族的成员分在库里的几个家族：${same.map((f) => f.record.family_id).join('、')}，请先合并`);
  const family = same[0] ?? existingFamily;
  const familyId = family?.record.family_id ?? `FAM-${(crawl!.seed ?? crawl!.members[0]!).docId}`;
  const target: Target = {
    packageId: family?.packageId ?? packageId,
    family,
    familyId,
    slots: slots.length ? { [packageId]: slots } : {},
  };
  const publications = crawl!.members.flatMap((m) => m.publications);

  if (!family && !slots.length) {
    if (!split) throw new UserError('新家族没有指明部位');
    const found = await placeNewFamily(
      { db, split, onPlace },
      library,
      packageId,
      planFamily(root, crawl!, target, localToday(), false).records,
      byTitle(crawl!.members)[0]?.facts?.title ?? familyId,
      alive,
    );
    if ('reason' in found) {
      await holdUnplaced(db, { familyId, domainId: packageId, title: found.title, request: publication, publications, reason: found.reason, claim: found.claim });
      return { state: 'unplaced', familyId, notes: [...notes, found.reason], fetched: [] };
    }
    target.docSlots = new Map([[found.docId, { domain: packageId, slots: found.slots, checked: found.checked }]]);
  }

  // 只有实际在线整簇抓取过才算全族核查；离线单件解析命中已有家族时按 partial 合并
  const plan = await writeFamily(root, crawl!, target, localToday(), !crawledOnline && Boolean(family), storer(db, root, alive, onWrite));
  await clearUnplaced(db, publications);
  await settlePending(db, plan.settled);
  notes.push(...plan.notes);
  return { state: 'done', familyId, notes, fetched: newlyFetched(plan, family) };
}
