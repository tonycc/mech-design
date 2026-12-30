<script setup lang="ts">
import { watch } from 'vue';
import { type Api, useApi } from '../lib/api.ts';
import { isBusy } from '../lib/job-steps.ts';
import JobProblem from './JobProblem.vue';
import JobResults from './JobResults.vue';
import JobSteps from './JobSteps.vue';

/** 处理记录里展开的一条 */
const props = defineProps<{ task: Api['job']['related'][number]; busy: boolean }>();
defineEmits<{ retry: []; close: [] }>();
const { data, error, reload } = useApi<Api['jobLogs']>(() => ({ path: `jobs/${props.task.id}/logs` }));
// 页面每次重新读取，没做完的和刚做完的跟着读
watch(() => props.task, (now, before) => { if (isBusy(now.state) || now.state !== before.state) void reload(); });
</script>

<template>
  <div class="record">
    <JobProblem :task="task" :busy="busy" @retry="$emit('retry')" @close="$emit('close')" />
    <JobSteps :task="task" />
    <button v-if="error" class="text-link" @click="reload">{{ error }}，重试</button>
    <JobResults v-else-if="data?.length" :kind="task.kind" :logs="data" class="results" />
  </div>
</template>

<style scoped>
.record { padding: 4px 16px 12px; }
.results { border-radius: var(--radius-control); background: var(--color-bg-page); }
</style>
