import { type JobKind, JOB_KINDS, JOB_PAGE, JOB_PAGES, type JobPage } from '@mech-design/shared/job';
import { ElMessageBox } from 'element-plus';
import { onUnmounted, ref } from 'vue';
import type { LocationQuery } from 'vue-router';
import { saveApi } from './api.ts';
import { loadBadges } from './state.ts';

/** 任务列表所在的地址 */
export const JOB_LIST: Record<JobPage, string> = { fetch: '/fetch', upload: '/upload', review: '/review/jobs' };
export const kindsOn = (page: JobPage): JobKind[] => JOB_KINDS.filter((k) => JOB_PAGE[k] === page);
/** 从任务打开的专利，地址里带着是哪个任务：菜单不变，可以返回，刷新后也一样 */
export const fromJob = (job: { id: number; kind: JobKind }) => ({ job: String(job.id), via: JOB_PAGE[job.kind] });
export const jobIn = ({ job, via }: LocationQuery) => (/^\d+$/.test(String(job)) && JOB_PAGES.some((p) => p === via) ? { nav: via as JobPage, back: `/jobs/${String(job)}` } : null);

/** 有任务在排队或运行时，每 3 秒读一次；上次还没读完就等下一轮。菜单旁的数字一起更新 */
export function usePolling(active: () => boolean, loading: () => boolean, reload: () => Promise<void>) {
  const timer = setInterval(() => { if (active() && !loading()) void reload().then(loadBadges); }, 3000);
  onUnmounted(() => clearInterval(timer));
}

/** 重试和关闭失败的任务，完成后重新读取 */
export function useJobActions(reload: () => Promise<void>) {
  const busy = ref(false);
  const failure = ref('');
  const act = async (path: string) => {
    if (busy.value) return;
    busy.value = true;
    failure.value = '';
    try {
      await saveApi('POST', path, {});
    } catch (e) {
      failure.value = (e as Error).message;
    }
    await reload();
    busy.value = false;
  };
  const retry = (id: number) => act(`jobs/${id}/retry`);
  const close = async (id: number, request: string) => {
    try {
      await ElMessageBox.confirm(`${request} 不再处理，也不再列入待办`, '关闭任务', { confirmButtonText: '关闭任务', cancelButtonText: '取消' });
    } catch {
      return;
    }
    await act(`jobs/${id}/close`);
  };
  return { busy, failure, act, retry, close };
}
