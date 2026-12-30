<script setup lang="ts">
import type { JobKind } from '@mech-design/shared/job';
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import FetchDialog from '../components/FetchDialog.vue';
import JobTable from '../components/JobTable.vue';
import ScheduleTable from '../components/ScheduleTable.vue';
import SourceTable from '../components/SourceTable.vue';
import { type Api, useApi } from '../lib/api.ts';
import { kindsOn } from '../lib/jobs.ts';
import { JOB_KIND } from '../lib/labels.ts';

const route = useRoute();
const router = useRouter();
const tab = computed(() => String(route.params.tab ?? ''));
const TABS = [['', '抓取任务'], ['schedules', '定期任务'], ['sources', '数据源']] as const;
const KINDS = kindsOn('fetch');
/** 条件写在地址里，看完一个任务返回时还在 */
const kind = computed(() => KINDS.find((k) => k === route.query.kind));
const choose = (next?: JobKind) => router.push({ path: '/fetch', query: next ? { kind: next } : {} });
// 在“数据源”里启用后换回来，要重新读
const { data: sources, error: unread, reload: readSources } = useApi<Api['dataSources']>(() => (tab.value === 'sources' ? null : { path: 'data-sources' }));
const off = computed(() => Boolean(sources.value && !sources.value.some((s) => s.state === 'enabled')));
const adding = ref(false);
const table = ref<InstanceType<typeof JobTable>>();
const saved = async (message: string) => {
  ElMessage.success(message);
  await choose();
  void table.value?.reload();
};
</script>

<template>
  <div class="ops-page">
    <div class="tab-bar">
      <div class="status-tabs"><RouterLink v-for="[key, name] in TABS" :key="key" class="status-tab" :class="{ active: tab === key }" replace :to="`/fetch${key ? `/${key}` : ''}`">{{ name }}</RouterLink></div>
      <div v-if="!tab" class="tab-end">
        <ElSelect :model-value="kind" clearable placeholder="全部任务" aria-label="任务" class="kind" @change="(k?: JobKind) => choose(k || undefined)"><ElOption v-for="k in KINDS" :key="k" :value="k" :label="JOB_KIND[k]" /></ElSelect>
        <ElButton type="primary" :disabled="off" @click="adding = true">抓取专利</ElButton>
      </div>
    </div>
    <ElAlert v-if="off && tab !== 'sources'" type="warning" :closable="false"><template #title>没有启用的数据源，不能抓取　<RouterLink replace to="/fetch/sources">去启用</RouterLink></template></ElAlert>
    <ElAlert v-if="unread" type="error" :closable="false"><template #title>{{ unread }}　<button class="text-link" @click="readSources">重试</button></template></ElAlert>
    <ScheduleTable v-if="tab === 'schedules'" />
    <SourceTable v-else-if="tab === 'sources'" />
    <JobTable v-else ref="table" :kinds="kind ? [kind] : KINDS" name="专利号" :empty="kind ? '没有这种任务' : '还没有抓取过专利'" />
    <FetchDialog v-if="adding" @saved="saved" @close="adding = false" />
  </div>
</template>

<style scoped>
.kind { width: 150px; }
</style>
