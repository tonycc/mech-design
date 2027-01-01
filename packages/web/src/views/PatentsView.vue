<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import GapAlert from '../components/GapAlert.vue';
import LightTag from '../components/LightTag.vue';
import PageState from '../components/PageState.vue';
import ScopeBar from '../components/ScopeBar.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName, RIGHT_TYPE } from '../lib/labels.ts';
import { domains, places, scope } from '../lib/state.ts';
import { GROUPS_PER_PAGE, usePages } from '../lib/pages.ts';

/** 一个家族的用语多的有几十个，先列前几个 */
const TERMS_SHOWN = 8;
type Row = Api['expired'][number]['patents'][number];
const route = useRoute();
const expired = computed(() => route.path === '/patents/expired');
/** 记住的部位可能已从知识库里去掉 */
const chosen = computed(() => domains.value.some((d) => d.id === scope.domain && d.slots.some((s) => s.id === scope.slot)));
const active = useApi<Api['patents']>(() => (!expired.value && chosen.value && places.value.length ? { path: 'patents', query: { domain: scope.domain, slot: scope.slot, countries: places.value } } : null));
/** 还没选国家时列不出专利，仍要提示有多少家族没有标注 */
const bare = useApi<Api['slot']>(() => (!expired.value && chosen.value && !places.value.length ? { path: 'slot', query: { domain: scope.domain, slot: scope.slot } } : null));
const dead = useApi<Api['expired']>(() => (expired.value ? { path: 'patents/expired' } : null));
const state = computed(() => (expired.value ? dead : active));
const families = computed(() => (expired.value ? dead.data.value : active.data.value?.families));
const paged = usePages(() => families.value ?? [], { size: GROUPS_PER_PAGE, reset: () => [scope.domain, scope.slot, places.value] });
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink class="status-tab" :class="{ active: !expired }" to="/patents">有效和待查</RouterLink>
      <RouterLink class="status-tab" :class="{ active: expired }" to="/patents/expired">已确认失效</RouterLink>
    </div>
    <ElAlert v-if="expired" type="warning" :closable="false" title="仅排除本件专利权利，仍须核对同部位其他有效专利。" />
    <template v-else>
      <ScopeBar slots />
      <ElAlert v-if="!chosen" type="warning" :closable="false" title="请先选择部位" />
      <GapAlert v-if="!places.length" :unplaced="bare.data.value?.unplaced" :unchecked="bare.data.value?.unchecked" :domain="scope.domain" />
      <GapAlert v-else-if="active.data.value" :countries="active.data.value.uncovered" :unplaced="active.data.value.unplaced" :unchecked="active.data.value.unchecked" :domain="scope.domain" />
    </template>
    <PageState v-if="state.error.value || state.loading.value" :loading="state.loading.value" :error="state.error.value" @retry="state.reload" />
    <template v-else-if="families">
      <section v-for="f in paged.rows" :key="f.familyId" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ f.assigneeOrAuthor }}</h2><span>{{ f.title }}</span></div>
        <div v-if="f.terms.length && !expired" class="terms">
          <span v-for="t in f.terms.slice(0, TERMS_SHOWN)" :key="t" class="term-tag">{{ t }}</span>
          <details v-if="f.terms.length > TERMS_SHOWN"><summary class="muted">另有 {{ f.terms.length - TERMS_SHOWN }} 个</summary><span v-for="t in f.terms.slice(TERMS_SHOWN)" :key="t" class="term-tag">{{ t }}</span></details>
        </div>
        <ElTable v-if="f.patents.length" :data="f.patents" class="data-table">
          <ElTableColumn label="国家" min-width="90"><template #default="{ row }: { row: Row }">{{ countryName(row.country) }}</template></ElTableColumn>
          <ElTableColumn label="专利" min-width="170"><template #default="{ row }: { row: Row }"><RouterLink class="mono" :to="`/patent/${encodeURIComponent(row.docId)}`">{{ row.effectivePublication }}</RouterLink></template></ElTableColumn>
          <ElTableColumn label="状态" min-width="220"><template #default="{ row }: { row: Row }"><LightTag :light="row.light" :reason="row.reason" /></template></ElTableColumn>
          <ElTableColumn label="类型" min-width="100"><template #default="{ row }: { row: Row }">{{ RIGHT_TYPE[row.patentRightType] }}</template></ElTableColumn>
          <ElTableColumn label="预计到期" min-width="120"><template #default="{ row }: { row: Row }"><span class="tabular">{{ row.estExpiry }}</span></template></ElTableColumn>
        </ElTable>
        <div v-if="f.designs" class="panel-item muted">外观设计 {{ f.designs }} 件，未筛查</div>
      </section>
      <ListPages :pages="paged" />
      <PageState v-if="!families.length" :empty="expired ? '没有经过查册确认失效的专利' : '所选部位和地区没有查到专利'" />
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>

<style scoped>
.terms { padding: 6px 16px 12px; border-bottom: 1px solid var(--color-border); }
.terms summary { width: fit-content; margin-top: 6px; cursor: pointer; }
</style>
