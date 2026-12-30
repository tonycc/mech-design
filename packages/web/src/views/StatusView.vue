<script setup lang="ts">
import { computed } from 'vue';
import LightTag from '../components/LightTag.vue';
import PageState from '../components/PageState.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { COMMON_COUNTRIES, countryName } from '../lib/labels.ts';
import { places } from '../lib/state.ts';
import { groupRows, usePages } from '../lib/pages.ts';

type Row = Api['status'][number]['patents'][number];
const countries = computed(() => [...new Set([...COMMON_COUNTRIES, ...places.value])]);
const { data, error, loading, reload } = useApi<Api['status']>(() => ({ path: 'status', query: { countries: countries.value } }));
const paged = usePages(() => (data.value ?? []).flatMap((g) => g.patents.map((patent) => ({ domain: g.domain, name: g.name, patent }))), { reset: () => countries.value });
const groups = computed(() => groupRows(paged.rows, (r) => r.domain).map(({ key, rows }) => ({ domain: key, name: rows[0]!.name, patents: rows.map((r) => r.patent) })));
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <PageState v-else-if="!data.length" empty="没有专利" />
    <section v-for="g in groups" :key="g.domain" class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">{{ g.name }}</h2></div>
      <ElTable :data="g.patents" class="data-table">
        <ElTableColumn label="专利" min-width="170" fixed><template #default="{ row }: { row: Row }"><RouterLink class="mono" :to="`/patent/${encodeURIComponent(row.docId)}`">{{ row.effectivePublication }}</RouterLink></template></ElTableColumn>
        <ElTableColumn v-for="c in countries" :key="c" :label="countryName(c)" min-width="190"><template #default="{ row }: { row: Row }"><LightTag v-if="row.lights[c]" v-bind="row.lights[c]" /></template></ElTableColumn>
      </ElTable>
    </section>
    <ListPages :pages="paged" />
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>
