<script setup lang="ts">
import { JOB_STEP_NAME, type JobKind } from '@mech-design/shared/job';
import { type Api, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { currentWording, JOB_KIND, JOB_STATE, JOB_TONE, jobName, timeText } from '../lib/labels.ts';
import { domainName } from '../lib/state.ts';
import { useWantedPage } from '../lib/pages.ts';
import ListPages from './ListPages.vue';
import PageState from './PageState.vue';
import StatusTag from './StatusTag.vue';

type Job = Api['jobs']['rows'][number];
const props = defineProps<{ kinds: JobKind[]; name: string; empty: string }>();
const { wanted, show } = useWantedPage();
const { data, error, loading, reload } = useApi<Api['jobs']>(() => ({ path: 'jobs', query: { kinds: props.kinds, page: wanted.value } }));
// 自动任务随时可能开始，所以一直读
usePolling(() => true, () => loading.value, reload);
const { busy, failure, retry } = useJobActions(reload);
const ended = (j: Job) => j.state === 'done' || j.state === 'closed';
defineExpose({ reload });
</script>

<template>
  <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
  <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
  <section v-else class="content-panel content-panel--flush">
    <ElTable :data="data.rows" row-key="id" class="data-table" :empty-text="empty">
      <ElTableColumn :label="name" min-width="190">
        <template #default="{ row }: { row: Job }"><div class="stack-cell"><RouterLink :to="`/jobs/${row.id}`" :class="{ mono: row.kind !== 'label' && row.kind !== 'merge' }">{{ jobName(row) }}</RouterLink><span v-if="row.title && jobName(row) !== row.title">{{ row.title }}</span></div></template>
      </ElTableColumn>
      <ElTableColumn label="品类" min-width="120"><template #default="{ row }: { row: Job }">{{ row.domains.map(domainName).join('、') }}</template></ElTableColumn>
      <ElTableColumn label="任务类型" width="130"><template #default="{ row }: { row: Job }">{{ JOB_KIND[row.kind] }}</template></ElTableColumn>
      <ElTableColumn label="当前步骤" width="130"><template #default="{ row }: { row: Job }">{{ ended(row) ? '' : JOB_STEP_NAME[row.step] }}</template></ElTableColumn>
      <ElTableColumn label="状态" min-width="200">
        <template #default="{ row }: { row: Job }"><div class="stack-cell"><span><StatusTag :tone="JOB_TONE[row.state]">{{ JOB_STATE[row.state] }}</StatusTag></span><span v-if="row.problem" class="muted problem">{{ currentWording(row.problem) }}</span></div></template>
      </ElTableColumn>
      <ElTableColumn label="结束时间" width="170"><template #default="{ row }: { row: Job }"><span class="tabular">{{ timeText(row.finishedAt) }}</span></template></ElTableColumn>
      <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Job }"><button v-if="row.state === 'failed'" class="text-link" :disabled="busy" :aria-label="`重试 ${jobName(row)}`" @click="retry(row.id)">重试</button></template></ElTableColumn>
    </ElTable>
    <ListPages :pages="{ ...data, show }" />
  </section>
</template>

<style scoped>
.problem { white-space: pre-line; }
</style>
