<script setup lang="ts">
import { JOB_STEP_NAME, PATENT_JOB_STATES, type PatentJobState } from '@mech-design/shared/job';
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { type Api, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { currentWording, JOB_KIND, JOB_STATE, jobTag, NO_TEXT, timeText } from '../lib/labels.ts';
import { useWantedPage } from '../lib/pages.ts';
import { domainName } from '../lib/state.ts';
import ListPages from './ListPages.vue';
import PageState from './PageState.vue';
import StatusTag from './StatusTag.vue';

/** 一件专利一行，各国的专利号合在一起 */
type Row = Api['patentJobs']['rows'][number];
const route = useRoute();
const router = useRouter();
/** 条件写在地址里，看完一件返回时还在 */
const state = computed(() => PATENT_JOB_STATES.find((s) => s === route.query.state));
const choose = (next?: PatentJobState) => router.push({ path: '/fetch', query: next ? { state: next } : {} });
const { wanted, show } = useWantedPage();
const { data, error, loading, reload } = useApi<Api['patentJobs']>(() => ({ path: 'jobs/patents', query: { state: state.value, page: wanted.value } }));
// 自动任务随时可能开始，所以一直读
usePolling(() => true, () => loading.value, reload);
const { busy, failure, retry } = useJobActions(reload);
const ended = (r: Row) => r.state === 'done' || r.state === 'closed';
defineExpose({ reload, clear: () => choose() });
</script>

<template>
  <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
  <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
  <section v-else class="content-panel content-panel--flush">
    <div class="panel-header">
      <ElSelect :model-value="state" clearable placeholder="全部状态" aria-label="状态" class="state" @change="(s?: PatentJobState) => choose(s || undefined)"><ElOption v-for="s in PATENT_JOB_STATES" :key="s" :value="s" :label="s === 'busy' ? '进行中' : s === 'textless' ? NO_TEXT : JOB_STATE[s]" /></ElSelect>
      <span class="muted tabular">{{ data.total }} 件专利</span>
    </div>
    <ElTable :data="data.rows" row-key="id" class="data-table" :empty-text="state ? '没有这种状态的专利' : '还没有抓取过专利'">
      <ElTableColumn label="专利号" min-width="190"><template #default="{ row }: { row: Row }"><div class="stack-cell"><RouterLink :to="{ path: `/jobs/${row.id}`, query: { via: 'fetch' } }" class="mono">{{ row.name }}</RouterLink><span v-if="row.title">{{ row.title }}</span></div></template></ElTableColumn>
      <ElTableColumn label="品类" min-width="120"><template #default="{ row }: { row: Row }">{{ row.domains.map(domainName).join('、') }}</template></ElTableColumn>
      <ElTableColumn label="最近任务" width="130"><template #default="{ row }: { row: Row }">{{ JOB_KIND[row.kind] }}</template></ElTableColumn>
      <ElTableColumn label="当前步骤" width="130"><template #default="{ row }: { row: Row }">{{ ended(row) ? '' : JOB_STEP_NAME[row.step] }}</template></ElTableColumn>
      <ElTableColumn label="状态" min-width="200"><template #default="{ row }: { row: Row }"><div class="stack-cell"><span><StatusTag :tone="jobTag(row).tone">{{ jobTag(row).label }}</StatusTag></span><span v-if="row.problem" class="muted problem">{{ currentWording(row.problem) }}</span></div></template></ElTableColumn>
      <ElTableColumn label="结束时间" width="170"><template #default="{ row }: { row: Row }"><span class="tabular">{{ timeText(row.finishedAt) }}</span></template></ElTableColumn>
      <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Row }"><button v-if="row.state === 'failed'" class="text-link" :disabled="busy" :aria-label="`重试 ${row.name}`" @click="retry(row.actId)">重试</button></template></ElTableColumn>
    </ElTable>
    <ListPages :pages="{ ...data, show }" />
  </section>
</template>

<style scoped>
.state { width: 150px; }
.problem { white-space: pre-line; }
</style>
