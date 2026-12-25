import { ElMessageBox } from 'element-plus';
import { computed, ref } from 'vue';
import { can } from './session.ts';
import { catalog } from './state.ts';

/** 只有产品方环境的平台负责人能处理 */
export const canReview = computed(() => Boolean(catalog.value?.collection) && can('manage'));

/** 只有产品方环境的研发负责人能审定 */
export const canApprove = computed(() => Boolean(catalog.value?.collection) && can('approve'));

/** 一次只做一项；失败的原因留在 failure 里。confirm 为空时直接做 */
export function useAction() {
  const busy = ref(false);
  const failure = ref('');
  const act = async (work: () => Promise<unknown>, confirm?: { title: string; message: string; button: string }): Promise<boolean> => {
    if (busy.value) return false;
    busy.value = true;
    failure.value = '';
    try {
      if (confirm && !(await ElMessageBox.confirm(confirm.message, confirm.title, { confirmButtonText: confirm.button, cancelButtonText: '取消' }).then(() => true, () => false))) return false;
      await work();
      return true;
    } catch (e) {
      failure.value = (e as Error).message;
      return false;
    } finally {
      busy.value = false;
    }
  };
  return { busy, failure, act };
}
