<script setup lang="ts">
import { JOB_KINDS, JOB_STEP_NAME, type JobKind } from '@mech-design/shared/job';
import { ref } from 'vue';
import JobTabs from '../components/JobTabs.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { JOB_KIND, JOB_STATE, JOB_TONE, jobName, timeText } from '../lib/labels.ts';

type Job = Api['jobs'][number];
const kind = ref<JobKind>();
const { data, error, loading, reload } = useApi<Api['jobs']>(() => ({ path: 'jobs', query: { kinds: kind.value } }));
// 自动任务随时可能开始，所以一直读
usePolling(() => true, () => loading.value, reload);
const { busy, failure, retry } = useJobActions(reload);
const ended = (j: Job) => j.state === 'done' || j.state === 'closed';
</script>

<template>
  <div class="ops-page">
    <JobTabs />
    <div class="filter-bar">
      <ElSelect v-model="kind" clearable placeholder="全部来源" aria-label="来源" class="kind" @clear="kind = undefined"><ElOption v-for="k in JOB_KINDS" :key="k" :value="k" :label="JOB_KIND[k]" /></ElSelect>
    </div>
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <section v-else class="content-panel content-panel--flush">
      <ElTable :data="data" row-key="id" class="data-table" :empty-text="kind ? '没有这种任务' : '还没有任务'">
        <ElTableColumn label="内容" min-width="230">
          <template #default="{ row }: { row: Job }"><div class="stack-cell"><RouterLink :to="`/jobs/${row.id}`" :class="{ mono: row.kind !== 'label' }">{{ jobName(row) }}</RouterLink><span v-if="row.title && row.kind !== 'label'">{{ row.title }}</span></div></template>
        </ElTableColumn>
        <ElTableColumn label="来源" width="150"><template #default="{ row }: { row: Job }">{{ JOB_KIND[row.kind] }}</template></ElTableColumn>
        <ElTableColumn label="步骤" width="130"><template #default="{ row }: { row: Job }">{{ ended(row) ? '' : JOB_STEP_NAME[row.step] }}</template></ElTableColumn>
        <ElTableColumn label="状态" min-width="240">
          <template #default="{ row }: { row: Job }"><div class="stack-cell"><span><StatusTag :tone="JOB_TONE[row.state]">{{ JOB_STATE[row.state] }}</StatusTag></span><span v-if="row.problem" class="muted problem">{{ row.problem }}</span></div></template>
        </ElTableColumn>
        <ElTableColumn label="时间" width="150"><template #default="{ row }: { row: Job }"><span class="tabular">{{ timeText(row.finishedAt ?? row.startedAt) }}</span></template></ElTableColumn>
        <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Job }"><button v-if="row.state === 'failed'" class="text-link" :disabled="busy" :aria-label="`重试 ${jobName(row)}`" @click="retry(row.id)">重试</button></template></ElTableColumn>
      </ElTable>
    </section>
  </div>
</template>

<style scoped>
.kind { width: 180px; }
.problem { white-space: pre-line; }
</style>
