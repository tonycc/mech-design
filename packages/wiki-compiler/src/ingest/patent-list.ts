// 导入专利号清单：逐个校验并排入抓取任务队列

import { type Db, type Handler, enqueueManualJob, lockDomains, patentSources, UserError } from '@mech-design/server';
import { parsePatentList, type PatentListImport } from '@mech-design/shared';
import { loadLibrary } from '../commit-records.ts';
import { checkRequest } from '../fetch-family.ts';
import { notMember } from '../patent-number.ts';

const MAX_LIST_SIZE = 200;

export interface ImportedPatentJob {
  id: number;
  request: string;
}

/** 校验并导入专利号清单，每个公开号排队一个抓取任务 */
export async function importPatentList(
  { db, root, runsJobs }: { db: Db; root: string; runsJobs: boolean },
  input: PatentListImport,
  handler: Handler,
): Promise<{ jobs: ImportedPatentJob[]; query: string }> {
  if (!runsJobs) throw new UserError('这里不运行任务。开发环境请用 pnpm dev 启动门户，不加 --demo');
  const { numbers, invalid } = parsePatentList(input.numbers);
  if (invalid.length) {
    const sample = invalid.slice(0, 8).join('、');
    throw new UserError(`清单中有 ${invalid.length} 项不像公开号：${sample}${invalid.length > 8 ? ' 等' : ''}。请填写带国家代码的公开号，如 US1234567B2`);
  }
  if (!numbers.length) throw new UserError('清单里没有专利号');
  if (numbers.length > MAX_LIST_SIZE) throw new UserError(`一次最多导入 ${MAX_LIST_SIZE} 个专利号，当前有 ${numbers.length} 个，请分批导入`);

  const unknownOffices = numbers.filter((n) => notMember(n)?.kind === 'unknown_office');
  if (unknownOffices.length) {
    throw new UserError(`清单中有不认识的国家或地区代码：${unknownOffices.slice(0, 8).join('、')}${unknownOffices.length > 8 ? ' 等' : ''}`);
  }

  // 校验品类和部位
  checkRequest(await loadLibrary({ db, root }), numbers[0]!, { domain: input.domain, slots: input.slots });
  // 确认至少有一个启用的数据源
  await patentSources(db);

  const jobs = await db.transaction(async (tx) => {
    await lockDomains(tx, 'using');
    checkRequest(await loadLibrary({ db: tx, root }), numbers[0]!, { domain: input.domain, slots: input.slots });
    const queued: ImportedPatentJob[] = [];
    for (const number of numbers) {
      const { id } = await enqueueManualJob(tx, 'fetch', number, {
        domain: input.domain,
        ...(input.slots.length ? { slots: input.slots } : {}),
        query: input.query,
      }, { by: handler.by, via: '专利抓取' });
      queued.push({ id, request: number });
    }
    return queued;
  });
  return { jobs, query: input.query };
}
