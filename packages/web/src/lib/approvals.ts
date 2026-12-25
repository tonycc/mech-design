import { ElMessage } from 'element-plus';
import { ref } from 'vue';
import { type Api, fetchApi } from './api.ts';

/** 待发布的更正和审定，各条设计知识按编号取自己的；只有研发负责人能读 */
export const approvals = ref<Api['approvals']>({});
let reading: Promise<void> | undefined;

async function read() {
  try {
    approvals.value = await fetchApi<Api['approvals']>('approvals');
  } catch (e) {
    ElMessage.error(`待审定的内容没有读取成功：${(e as Error).message}`);
  } finally {
    reading = undefined;
  }
}
/** 一页有很多条内容时，只读一次 */
export const loadApprovals = () => (reading ??= read());
/** 审定后用：正在读的可能还没有刚审定的 */
export async function reloadApprovals() {
  await reading;
  await loadApprovals();
}
