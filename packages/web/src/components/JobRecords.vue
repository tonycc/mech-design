<script setup lang="ts">
import { originText } from '@mech-design/shared/job';
import { ref, watch } from 'vue';
import type { Api } from '../lib/api.ts';
import { JOB_KIND, JOB_STATE, JOB_TONE, timeText } from '../lib/labels.ts';
import { usePages } from '../lib/pages.ts';
import JobRecord from './JobRecord.vue';
import ListPages from './ListPages.vue';
import StatusTag from './StatusTag.vue';

type Task = Api['job']['related'][number];
/** opened 是从列表点进来、上面没有显示的那一条，直接展开 */
const props = defineProps<{ tasks: Task[]; opened: number | null; busy: boolean }>();
defineEmits<{ retry: [task: Task]; close: [task: Task] }>();
const pages = usePages(() => props.tasks, { name: 'jobs', at: (t) => t.id === props.opened });
const open = ref<string[]>([]);
watch(() => props.opened, (id) => { open.value = id === null ? [] : [String(id)]; }, { immediate: true });
const isOpen = (t: Task) => open.value.includes(String(t.id));
const toggle = (t: Task) => { open.value = isOpen(t) ? open.value.filter((id) => id !== String(t.id)) : [...open.value, String(t.id)]; };
</script>

<template>
  <section class="content-panel content-panel--flush">
    <div class="panel-header"><h2 class="panel-title">处理记录 {{ tasks.length }}</h2></div>
    <ElTable :data="pages.rows" row-key="id" class="data-table records" :expand-row-keys="open">
      <ElTableColumn type="expand" width="1" class-name="arrow"><template #default="{ row }: { row: Task }"><JobRecord :task="row" :busy="busy" @retry="$emit('retry', row)" @close="$emit('close', row)" /></template></ElTableColumn>
      <ElTableColumn label="任务类型" width="150"><template #default="{ row }: { row: Task }">{{ JOB_KIND[row.kind] }}</template></ElTableColumn>
      <ElTableColumn label="发起原因" min-width="180"><template #default="{ row }: { row: Task }">{{ row.origin?.reason ?? '未记录' }}</template></ElTableColumn>
      <ElTableColumn label="发起方式" min-width="200"><template #default="{ row }: { row: Task }">{{ row.origin ? originText(row.origin) : '未记录' }}</template></ElTableColumn>
      <ElTableColumn label="状态" width="110"><template #default="{ row }: { row: Task }"><StatusTag :tone="JOB_TONE[row.state]">{{ JOB_STATE[row.state] }}</StatusTag></template></ElTableColumn>
      <ElTableColumn label="结束时间" width="170"><template #default="{ row }: { row: Task }"><span class="tabular">{{ timeText(row.finishedAt) }}</span></template></ElTableColumn>
      <ElTableColumn label="操作" width="110"><template #default="{ row }: { row: Task }"><button class="text-link" :aria-expanded="isOpen(row)" :aria-label="`${isOpen(row) ? '收起' : '查看详情'}，${JOB_KIND[row.kind]} ${timeText(row.finishedAt ?? row.startedAt)}`" @click="toggle(row)">{{ isOpen(row) ? '收起' : '查看详情' }}</button></template></ElTableColumn>
    </ElTable>
    <ListPages :pages="pages" />
  </section>
</template>

<style scoped>
/* 由“查看详情”展开，不用表格自带的箭头 */
.records :deep(.arrow .cell) { display: none; }
.records :deep(.el-table__expanded-cell) { padding: 0; }
.records :deep(.el-table__expanded-cell:hover) { background: none !important; }
/* 放不下全部列时，每条上下排列，操作不会被挤出画面 */
@media (max-width: 1120px) {
  .records :deep(.el-table__header-wrapper), .records :deep(.arrow), .records :deep(colgroup) { display: none; }
  .records :deep(table), .records :deep(tbody) { display: block; width: 100% !important; }
  .records :deep(tbody > tr) { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 12px 16px; border-top: 1px solid var(--color-border); }
  .records :deep(tbody > tr:first-child) { border-top: 0; }
  .records :deep(tbody > tr > td) { padding: 0; border: 0; }
  .records :deep(tbody > tr > td > .cell) { padding: 0; }
  .records :deep(td:nth-child(3)), .records :deep(td:nth-child(4)), .records :deep(td:nth-child(6)) { flex: 1 0 100%; order: 1; }
  .records :deep(td:nth-child(7)) { margin-left: auto; }
  .records :deep(tbody > tr:has(> .el-table__expanded-cell)) { padding: 0; border-top: 0; }
  .records :deep(tbody > tr > .el-table__expanded-cell) { min-width: 0; flex: 1 1 100%; }
}
</style>
