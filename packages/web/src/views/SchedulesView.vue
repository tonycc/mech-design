<script setup lang="ts">
import { SCHEDULE_NAME } from '@mech-design/shared/job';
import { ref } from 'vue';
import JobTabs from '../components/JobTabs.vue';
import PageState from '../components/PageState.vue';
import ScheduleDialog from '../components/ScheduleDialog.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { timeText } from '../lib/labels.ts';

type Schedule = Api['schedules'][number];
const { data, error, loading, reload } = useApi<Api['schedules']>(() => ({ path: 'schedules' }));
/** 已到时间、等着排上队的 */
const due = (s: Schedule) => s.enabled && new Date(s.nextRunAt).getTime() <= Date.now();
usePolling(() => Boolean(data.value?.some(due)), () => loading.value, reload);
const { busy, failure, act } = useJobActions(reload);
const editing = ref<Schedule | null>(null);
const closed = () => {
  editing.value = null;
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <JobTabs />
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <section v-else class="content-panel content-panel--flush">
      <ElTable :data="data" row-key="kind" class="data-table">
        <ElTableColumn label="任务" min-width="170"><template #default="{ row }: { row: Schedule }">{{ SCHEDULE_NAME[row.kind] }}</template></ElTableColumn>
        <ElTableColumn label="间隔" width="120"><template #default="{ row }: { row: Schedule }">每 {{ row.days }} 天</template></ElTableColumn>
        <ElTableColumn label="下次运行" min-width="170"><template #default="{ row }: { row: Schedule }"><StatusTag v-if="!row.enabled" tone="neutral">停用</StatusTag><template v-else-if="due(row)">等待开始</template><span v-else class="tabular">{{ timeText(row.nextRunAt) }}</span></template></ElTableColumn>
        <ElTableColumn label="操作" width="150" fixed="right">
          <template #default="{ row }: { row: Schedule }"><div class="row-actions">
            <button v-if="row.enabled" class="text-link" :disabled="busy || due(row)" :aria-label="`立即运行 ${SCHEDULE_NAME[row.kind]}`" @click="act(`schedules/${row.kind}/run`)">立即运行</button>
            <button class="text-link" :aria-label="`设置 ${SCHEDULE_NAME[row.kind]}`" @click="editing = row">设置</button>
          </div></template>
        </ElTableColumn>
      </ElTable>
    </section>
    <ScheduleDialog v-if="editing" :schedule="editing" @close="closed" />
  </div>
</template>

<style scoped>
.row-actions { display: flex; gap: 12px; }
.text-link:disabled { cursor: default; opacity: .6; }
</style>
