import { ElMessage } from 'element-plus';
import { ref } from 'vue';
import { type Api, fetchApi } from './api.ts';

/** 全部报告，各条内容旁按编号取自己的 */
export const reports = ref<Api['reports']>([]);
let reading: Promise<void> | undefined;

async function read() {
  try {
    reports.value = await fetchApi<Api['reports']>('reports');
  } catch (e) {
    ElMessage.error(`报告的错误没有读取成功：${(e as Error).message}`);
  } finally {
    reading = undefined;
  }
}
/** 一页有很多条内容时，只读一次 */
export const loadReports = () => (reading ??= read());
/** 提交后用：正在读的可能还没有刚提交的 */
export async function reloadReports() {
  await reading;
  await loadReports();
}
