import { ElMessageBox } from 'element-plus';
import { onUnmounted, ref } from 'vue';
import { saveApi } from './api.ts';

/** 有任务在排队或运行时，每 3 秒读一次；上次还没读完就等下一轮 */
export function usePolling(active: () => boolean, loading: () => boolean, reload: () => Promise<void>) {
  const timer = setInterval(() => { if (active() && !loading()) void reload(); }, 3000);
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
