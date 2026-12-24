import { isReviewed } from '@mech-design/shared/review-state';
import { ElMessageBox } from 'element-plus';
import { computed, reactive, ref } from 'vue';
import type { Api } from './api.ts';
import { can } from './session.ts';
import { catalog } from './state.ts';

/** 只有产品方环境的平台负责人能处理 */
export const canReview = computed(() => Boolean(catalog.value?.collection) && can('manage'));

type Knowledge = Pick<Api['knowledge'][number], 'recordId' | 'contentHash' | 'reviewedBy' | 'reviewedOn'>;
const keyOf = (k: Knowledge) => `${k.recordId} ${k.contentHash}`;
/** 刚标过的。同一条会出现在几个页面里，不为此重新读取整页 */
const marked = reactive(new Map<string, { reviewedBy: string; reviewedOn: string }>());
export const mark = (k: Knowledge, by: string, on: string) => marked.set(keyOf(k), { reviewedBy: by, reviewedOn: on });
/** 核对人和日期；没有核对过的为 null */
export const reviewOf = (k: Knowledge) => {
  const now = marked.get(keyOf(k)) ?? k;
  return isReviewed(now) ? now : null;
};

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
