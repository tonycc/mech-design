// 只测其中一步时用：代替任务占着锁运行
import { beginJob, duePublications, endJob, withFetchLock } from '@mech-design/server';
import { fetchFamily as fetchStep, type FetchOptions, loadLibrary, missingIn, retryFamily, type RetryResult } from '@mech-design/wiki-compiler';

export const fetchFamily = (input: string, options: FetchOptions, place: { domain?: string; slots?: string[] } = {}) =>
  withFetchLock(options.db, async (alive) => {
    const job = await beginJob(options.db, 'fetch', input, place);
    try {
      return await fetchStep(input, options, place, { job, alive });
    } finally {
      await endJob(options.db, job.id, { state: 'done' }).catch(() => undefined);
    }
  });

/** 依次重试各家族；没有到时间的不算 */
export async function retryMissing(options: FetchOptions, all = false): Promise<(RetryResult & { familyId: string })[]> {
  const results: (RetryResult & { familyId: string })[] = [];
  for (const { family, wanted } of missingIn(await loadLibrary(options))) {
    if (!all && !(await duePublications(options.db, wanted)).length) continue;
    const familyId = family.record.family_id;
    await withFetchLock(options.db, async (alive) => {
      const job = await beginJob(options.db, 'retry', familyId);
      results.push({ familyId, ...(await retryFamily(familyId, options, { job, alive }, all)) });
      await endJob(options.db, job.id, { state: 'done' });
    });
  }
  return results;
}
