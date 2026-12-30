<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import CoverageDialog from '../components/CoverageDialog.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName, COVERAGE_STATE, COVERAGE_TONE } from '../lib/labels.ts';
import { domainName, slotName } from '../lib/state.ts';
import { groupRows, usePages } from '../lib/pages.ts';
import { useSought } from '../lib/sought.ts';

type Row = Api['coverage'][number];
const { data, error, loading, reload } = useApi<Api['coverage']>(() => ({ path: 'coverage' }));
const route = useRoute();
/** 待办里用的编号；待发布的不列入待办 */
const idOf = (r: Row) => (r.state === 'pending' ? '' : `coverage-${r.domainId}-${r.country}-${r.componentSlot}`);
const paged = usePages(() => [...new Set(data.value?.map((r) => r.domainId))].sort().flatMap((id) => data.value!.filter((r) => r.domainId === id)), { at: (r) => idOf(r) === route.query.at });
useSought(data);
const groups = computed(() => groupRows(paged.rows, (r) => r.domainId));
const keyOf = (r: Row) => `${r.state === 'pending' ? 'pending' : 'published'}/${r.componentSlot}/${r.country}`;

const editing = ref<{ from: Row | null } | null>(null);
const closed = () => {
  editing.value = null;
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <section v-if="!data.length" class="content-panel content-panel--flush"><div class="panel-header"><span class="muted">没有采集记录，所有地区都显示“未覆盖”</span><ElButton type="primary" class="panel-end" @click="editing = { from: null }">登记</ElButton></div></section>
      <section v-for="(g, i) in groups" :key="g.key" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ domainName(g.key) }}</h2><ElButton v-if="!i" type="primary" class="panel-end" @click="editing = { from: null }">登记</ElButton></div>
        <ElTable :data="g.rows" :row-key="keyOf" class="data-table">
          <ElTableColumn label="状态" width="130"><template #default="{ row }: { row: Row }"><StatusTag :id="idOf(row) || undefined" :tone="COVERAGE_TONE[row.state]">{{ COVERAGE_STATE[row.state] }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="地区" width="80"><template #default="{ row }: { row: Row }">{{ countryName(row.country) }}</template></ElTableColumn>
          <ElTableColumn label="部位" min-width="100"><template #default="{ row }: { row: Row }">{{ slotName(row.domainId, row.componentSlot) }}</template></ElTableColumn>
          <ElTableColumn label="检索式" min-width="180"><template #default="{ row }: { row: Row }"><span class="query">{{ row.query }}</span></template></ElTableColumn>
          <ElTableColumn label="数据源" prop="dataSource" min-width="110" />
          <ElTableColumn label="检索日期" width="115"><template #default="{ row }: { row: Row }"><span class="tabular">{{ row.searchedOn }}</span></template></ElTableColumn>
          <ElTableColumn label="与官方库核对" min-width="110"><template #default="{ row }: { row: Row }"><div class="stack-cell"><span>{{ row.officialCheckResult ?? '未核对' }}</span><span v-if="row.officialCheckNote">{{ row.officialCheckNote }}</span><span v-if="row.checkedBy" class="muted">{{ row.checkedBy }}</span></div></template></ElTableColumn>
          <ElTableColumn label="有效期至" width="115"><template #default="{ row }: { row: Row }"><span class="tabular">{{ row.validUntil }}</span></template></ElTableColumn>
          <ElTableColumn label="操作" width="100" fixed="right"><template #default="{ row }: { row: Row }"><button class="text-link" :aria-label="`重新登记 ${countryName(row.country)} ${slotName(row.domainId, row.componentSlot)}`" @click="editing = { from: row }">重新登记</button></template></ElTableColumn>
        </ElTable>
      </section>
      <ListPages :pages="paged" />
    </template>
    <CoverageDialog v-if="editing" :from="editing.from" @saved="ElMessage.success('已保存，待发布')" @close="closed" />
  </div>
</template>

<style scoped>
.query { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
