// 按报告的错误更正一条设计知识：只改结论和适用条件，检查通过后写入 records/ 并立即发布。
// 改动先攒着、由平台负责人确认后再发布，由 P1-51 完成

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { closeReport, type Db, describeError, getOpenReport, type Handler, schema, UserError, withFetchLock } from '@mech-design/server';
import { type KnowledgeCorrection, type KnowledgeRecord, UNITS } from '@mech-design/shared';
import { eq, sql } from 'drizzle-orm';
import { isMap, isScalar, isSeq, parse, parseDocument } from 'yaml';
import { type Changes, readGood, tryChanges, write } from './family-records.ts';
import { readLibrary } from './library.ts';
import { importLibrary, knowledgeHash } from './sync-index.ts';

/** 单位的其他写法，按 NFKC 归一以后的样子 */
const UNIT_ALIASES: Record<string, string> = { 'μm': 'um', 微米: 'um', 毫米: 'mm', 米: 'm', '°C': 'degC', 摄氏度: 'degC', '°': 'deg', 度: 'deg', 千克: 'kg', 克: 'g', 秒: 's', 分钟: 'min', 小时: 'h', 'N*m': 'N·m', 'N*mm': 'N·mm', 'r/min': 'rpm', 元: 'CNY' };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UNIT = [...UNITS.filter((u) => u !== '1'), ...Object.keys(UNIT_ALIASES)].sort((a, b) => b.length - a.length).map((u) => escape(u.normalize('NFKC'))).join('|');
/** “第 2 级”这类序号不算；不认识的单位照原文留着，不当作没有单位 */
const QUANTITY = new RegExp(`(?<![\\d.]|第\\s*)(?:(?<![\\w%])(-))?(\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d*\\.\\d+|\\d+)(?:\\s*(?:(${UNIT})(?![A-Za-z\\d/·*^])|([A-Za-zμΩ°%‰][^\\s,，。；;、）)]*)))?`, 'gu');

interface Quantity { value: number; unit: string; text: string }
/** 文字里的数量；没有写单位的记为 1 */
const quantities = (text: string): Quantity[] =>
  [...text.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').matchAll(QUANTITY)].map(([whole, sign, digits, known, other]) => ({
    value: Number((sign ?? '') + digits!.replaceAll(',', '')),
    unit: known ? (UNIT_ALIASES[known] ?? known) : (other ?? '1'),
    text: whole.trim(),
  }));

/** 带数值的知识，数值另记一栏，不在这里改。返回新结论里新出现、又与该数值和单位不都相同的数；原来写着的可以保留或删掉 */
export function conflictingValue({ statement, value, unit }: Pick<KnowledgeRecord, 'statement' | 'value' | 'unit'>, corrected: string): string | undefined {
  if (value === undefined || !unit) return undefined;
  const allowed = [{ value, unit: unit as string }, ...quantities(statement)];
  return quantities(corrected).find((q) => !allowed.some((a) => a.value === q.value && a.unit === q.unit))?.text;
}

/** 只替换这一条里改动的几个值，其余文字、排版和注释都不动 */
export function editKnowledge(source: string, recordId: string, changes: Partial<Record<'statement' | 'conditions' | 'reviewed_by', string | null>>): string {
  const list = parseDocument(source).get('knowledge');
  const index = isSeq(list) ? list.items.findIndex((k) => isMap(k) && k.get('record_id') === recordId) : -1;
  const record = isSeq(list) ? list.items[index] : undefined;
  const spots = Object.entries(changes).map(([key, value]) => {
    const node = isMap(record) ? record.get(key, true) : undefined;
    return { value, range: isScalar(node) ? node.range : undefined };
  });
  const expected = parse(source);
  if (index >= 0) Object.assign(expected.knowledge[index], changes);
  let edited = source;
  for (const { value, range } of spots.sort((a, b) => (b.range?.[0] ?? 0) - (a.range?.[0] ?? 0))) {
    if (!range) continue;
    const block = edited.slice(range[0], range[1]);
    edited = edited.slice(0, range[0]) + JSON.stringify(value) + (block.endsWith('\n') ? '\n' : '') + edited.slice(range[1]);
  }
  // 用了锚点等特殊写法时，可能没改成，或连带改了别的记录
  let result: unknown;
  try {
    result = parse(edited);
  } catch {
    result = undefined;
  }
  if (index < 0 || !isDeepStrictEqual(result, expected)) throw new UserError(`${recordId} 在记录文件里的写法不能自动更正，请直接修改记录，再选“已转去修改记录”`);
  return edited;
}

/** 提交时连接中断，可能已经生效。锁住这一行再看，等还没结束的提交有了结果；查不到时返回 undefined */
async function wasCorrected(db: Db, reportId: number): Promise<boolean | undefined> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '10s'`);
      const [report] = await tx.select({ status: schema.errorReports.status }).from(schema.errorReports).where(eq(schema.errorReports.id, reportId)).for('update');
      return report?.status === 'corrected';
    });
  } catch (e) {
    console.error(describeError(e));
    return undefined;
  }
}

/** 更正并处理这条报错；没有这条报错时返回 null。检查不通过或发布失败时，文件、门户和报错都不变；还原不了，或不知道有没有发布的，如实说明 */
export async function correctKnowledge({ db, root }: { db: Db; root: string }, reportId: number, input: KnowledgeCorrection, handler: Handler): Promise<object | null> {
  return withFetchLock(db, async (alive) => {
    const report = await getOpenReport(db, reportId);
    if (!report) return null;
    if (report.targetType !== 'knowledge') throw new UserError('这里只能更正设计知识，其他内容请直接修改记录');
    const library = readGood(root);
    const entry = library.knowledge.find((k) => k.record.record_id === report.targetId);
    const [published] = await db.select({ contentHash: schema.designKnowledge.contentHash }).from(schema.designKnowledge).where(eq(schema.designKnowledge.recordId, report.targetId));
    if (!entry || !published) throw new UserError(`${report.targetId} 已经移除，不能更正`);
    const { where, record } = entry;
    const same = (key: 'statement' | 'conditions') => record[key].trim() === input[key];

    const changes: Changes = new Map();
    if (knowledgeHash(library, record) !== published.contentHash) {
      // 文件已改而没有发布：要么是上次写好文件后中断了，要么有人直接改了文件
      if (!(same('statement') && same('conditions') && record.reviewed_by === null)) {
        await importLibrary(db, library);
        throw new UserError('记录文件里的这条知识已经改过，刚刚才发布。请刷新页面，核对后再更正');
      }
    } else {
      if (published.contentHash !== input.contentHash) throw new UserError('这条知识刚刚改过，没有保存。请刷新页面，核对后再更正');
      if (same('statement') && same('conditions')) throw new UserError('结论和适用条件都没有改动，没有保存');
      const conflict = same('statement') ? undefined : conflictingValue(record, input.statement);
      if (conflict) throw new UserError(`这条知识另记有数值 ${record.value}${record.unit === '1' ? '' : ` ${record.unit}`}，结论里不能新写其他数（${conflict}）。请直接修改记录，再选“已转去修改记录”`);
      changes.set(where, editKnowledge(readFileSync(join(root, where), 'utf8'), report.targetId, {
        ...(same('statement') ? {} : { statement: input.statement }),
        ...(same('conditions') ? {} : { conditions: input.conditions }),
        // 内容变了，以前的核对不再算数
        reviewed_by: null,
      }));
      const errors = tryChanges(root, changes);
      if (errors.length) throw new UserError(`改动后有 ${errors.length} 处不合格，没有保存：\n${errors.map((e) => `${e.where}  ${e.message}`).join('\n')}`);
    }

    const before: Changes = new Map([...changes.keys()].map((file) => [file, readFileSync(join(root, file), 'utf8')]));
    let written = false;
    try {
      // 发布与处理结果一起生效；先占住这条报错，别人正在处理时不动文件
      return await db.transaction(async (tx) => {
        const closed = await closeReport(tx, reportId, 'corrected', input.note, handler);
        if (!closed) return null;
        alive();
        write(root, changes);
        written = true;
        await importLibrary(tx, readLibrary(root));
        return closed;
      });
    } catch (e) {
      // 还没有动文件，或 write 自己已经还原
      if (!written && e instanceof UserError) throw e;
      console.error(describeError(e));
      if (!written) throw new UserError('没有发布成功，记录和报错都没有改动。请排除启动门户的窗口里的报错后再试');
      const committed = await wasCorrected(db, reportId);
      if (committed) return {};
      if (committed === undefined) {
        throw new UserError(`数据库连接中断，不知道这次更正有没有发布。${where} 里已是新内容，没有还原。请重启门户，核对门户上的内容和这条报错`);
      }
      try {
        write(root, before);
      } catch (failure) {
        console.error(failure);
        throw new UserError(`没有发布成功，报错仍待处理，但 ${where} 没能还原，里面可能还是新内容，请人工检查`);
      }
      throw new UserError('没有发布成功，记录已还原，报错仍待处理。请排除启动门户的窗口里的报错后再试');
    }
  });
}
