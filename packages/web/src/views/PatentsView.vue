<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import FamilySummary from '../components/FamilySummary.vue';
import LightTag from '../components/LightTag.vue';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import RangeNote from '../components/RangeNote.vue';
import ScopeBar from '../components/ScopeBar.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName, type Light, LIGHT_NAME, RIGHT_TYPE } from '../lib/labels.ts';
import { GROUPS_PER_PAGE, usePages } from '../lib/pages.ts';
import { places } from '../lib/state.ts';

type Family = Api['patents']['families'][number];
type Row = Family['patents'][number] & { countries: string[] };
const route = useRoute();
const expired = computed(() => route.path === '/patents/expired');

const text = ref('');
const asked = reactive({ q: '', light: '' as Light | '', owner: '' });
/** 清空搜索框时立即恢复全部 */
watch(text, (t) => { if (!t) asked.q = ''; });
const active = useApi<Api['patents']>(() => (!expired.value && places.value.length ? { path: 'patents', query: { countries: places.value, q: asked.q } } : null));
const dead = useApi<Api['expired']>(() => (expired.value ? { path: 'patents/expired', query: { q: asked.q } } : null));
const state = computed(() => (expired.value ? dead : active));
const data = computed(() => state.value.data.value);
const owners = computed(() => [...new Set((data.value?.families ?? []).map((f) => f.assigneeOrAuthor))].sort());
const families = computed(() => (data.value?.families ?? []).filter((f) => (!asked.owner || f.assigneeOrAuthor === asked.owner) && (expired.value || !asked.light || f.patents.some((p) => p.light === asked.light))));
const paged = usePages(() => families.value, { size: GROUPS_PER_PAGE, reset: () => [places.value, asked] });
/** 同一件在各国的状态和到期日都相同的合成一行 */
const rowsOf = (f: Family): Row[] => {
  const rows = new Map<string, Row>();
  for (const p of f.patents) {
    const key = [p.docId, p.light, p.reason, p.estExpiry].join('|');
    const same = rows.get(key);
    if (same) same.countries.push(p.country);
    else rows.set(key, { ...p, countries: [p.country] });
  }
  return [...rows.values()];
};
const empty = computed(() => {
  if (data.value?.total) return '没有符合条件的专利';
  if (expired.value) return '没有经过查册确认失效的专利';
  return active.data.value?.stock.some((s) => s.patents) ? '所选地区的专利都已确认失效' : '库里没有所选地区的专利';
});
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink class="status-tab" :class="{ active: !expired }" to="/patents">有效和待查</RouterLink>
      <RouterLink class="status-tab" :class="{ active: expired }" to="/patents/expired">已确认失效</RouterLink>
    </div>
    <ElAlert v-if="expired" type="warning" :closable="false" title="仅排除本件专利权利，仍须核对其他有效专利。" />
    <template v-else>
      <ScopeBar />
      <RangeNote v-if="!places.length || active.data.value" :stock="places.length ? active.data.value!.stock : null" />
    </template>
    <form v-if="expired || places.length" class="filter-bar" role="search" @submit.prevent="asked.q = text.trim()">
      <ElInput v-model="text" type="search" clearable placeholder="关键词" aria-label="关键词" maxlength="200" class="search" />
      <ElSelect v-if="!expired" v-model="asked.light" aria-label="灯号" class="pick"><ElOption value="" label="全部灯号" /><ElOption v-for="l in (['RED', 'YELLOW'] as const)" :key="l" :value="l" :label="LIGHT_NAME[l]" /></ElSelect>
      <ElSelect v-model="asked.owner" filterable aria-label="专利权人" class="pick"><ElOption value="" label="全部专利权人" /><ElOption v-for="o in owners" :key="o" :value="o" :label="o" /></ElSelect>
      <ElButton native-type="submit">筛选</ElButton>
      <span v-if="data" class="muted tabular">{{ families.length === data.total ? `${data.total} 个家族` : `${data.total} 个家族中的 ${families.length} 个` }}</span>
    </form>
    <PageState v-if="state.error.value || state.loading.value" :loading="state.loading.value" :error="state.error.value" @retry="state.reload" />
    <template v-else-if="data">
      <section v-for="f in paged.rows" :key="f.familyId" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ f.title }}</h2><span class="muted">{{ f.assigneeOrAuthor }}</span></div>
        <FamilySummary :summary="f.summary" :title="f.title" />
        <ElTable v-if="f.patents.length" :data="rowsOf(f)" class="data-table">
          <ElTableColumn label="国家" min-width="120"><template #default="{ row }: { row: Row }">{{ row.countries.map(countryName).join('、') }}</template></ElTableColumn>
          <ElTableColumn label="专利" min-width="170"><template #default="{ row }: { row: Row }"><RouterLink class="mono" :to="`/patent/${encodeURIComponent(row.docId)}`">{{ row.effectivePublication }}</RouterLink></template></ElTableColumn>
          <ElTableColumn label="状态" min-width="220"><template #default="{ row }: { row: Row }"><LightTag :light="row.light" :reason="row.reason" /></template></ElTableColumn>
          <ElTableColumn label="类型" min-width="100"><template #default="{ row }: { row: Row }">{{ RIGHT_TYPE[row.patentRightType] }}</template></ElTableColumn>
          <ElTableColumn label="预计到期" min-width="120"><template #default="{ row }: { row: Row }"><span class="tabular">{{ row.estExpiry }}</span></template></ElTableColumn>
        </ElTable>
        <div v-if="f.designs" class="panel-item muted">外观设计 {{ f.designs }} 件，未筛查</div>
      </section>
      <ListPages :pages="paged" />
      <PageState v-if="!families.length" :empty="empty" />
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>

<style scoped>
.search { width: 260px; }
.pick { width: 180px; }
</style>
