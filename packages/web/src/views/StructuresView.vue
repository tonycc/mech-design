<script setup lang="ts">
import { computed } from 'vue';
import PageState from '../components/PageState.vue';
import RangeNote from '../components/RangeNote.vue';
import ScopeBar from '../components/ScopeBar.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName, LIGHT_NAME, VERDICT_NAME } from '../lib/labels.ts';
import { decisiveSummary } from '../lib/verdict.ts';
import { places, scope } from '../lib/state.ts';

const { data, answered, error, loading, reload } = useApi<Api['structures']>(() => (places.value.length ? { path: 'structures', query: { countries: places.value } } : null));

type Row = Api['structures']['structures'][number];
/** 风险小的排前面：每件专利按结果计分，白灯和没有共同用语的不计 */
const WEIGHT = { complete: 100, depends: 30, counsel: 10, see_text: 10, missing: 0 };
const load = (r: Row) => r.results.reduce((n, x) => n + (x.comparison ? WEIGHT[x.comparison.verdict] : 0), 0);
const rows = computed(() => [...(data.value?.structures ?? [])].sort((a, b) => load(a) - load(b)));
const cells = (row: Row, country: string) => row.results.filter((r) => r.country === country && r.related);
const others = (row: Row, country: string) => row.results.filter((r) => r.country === country && !r.related).length;
const failures = (row: Row) => row.related.filter((k) => k.kind === 'failure_mode');
</script>

<template>
  <div class="ops-page">
    <ScopeBar />
    <RangeNote v-if="!places.length" :stock="null" />
    <PageState v-else-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <RangeNote :stock="data.stock" />
      <template v-if="rows.length">
        <section class="content-panel content-panel--flush">
          <ElTable :data="rows" class="data-table matrix" row-key="structure.recordId">
            <ElTableColumn label="结构" min-width="180" fixed>
              <template #default="{ row }: { row: Row }"><RouterLink :to="`/structure/${encodeURIComponent(row.structure.recordId)}`" class="name">{{ row.structure.statement }}</RouterLink></template>
            </ElTableColumn>
            <ElTableColumn v-for="c in places" :key="c" min-width="112">
              <template #header>{{ countryName(c) }}<small v-if="scope.make.includes(c)">生产</small></template>
              <template #default="{ row }: { row: Row }">
                <span v-if="!answered.includes(c)" class="muted">正在读取…</span>
                <span v-else-if="!cells(row, c).length && !others(row, c)" class="muted">库里没有专利</span>
                <template v-for="x in cells(row, c)" :key="x.docId">
                  <RouterLink v-if="!x.comparison" class="result" :to="`/patent/${encodeURIComponent(x.docId)}`"><span class="dot dot--WHITE" />{{ x.reason }}</RouterLink>
                  <RouterLink v-else class="result" :class="x.comparison.verdict" :to="`/structure/${encodeURIComponent(row.structure.recordId)}/${c}`">
                    <b><span class="dot" :class="`dot--${x.light}`" role="img" :title="`${LIGHT_NAME[x.light]} ${x.reason}`" :aria-label="`${LIGHT_NAME[x.light]} ${x.reason}`" />{{ VERDICT_NAME[x.comparison.verdict] }}</b>{{ decisiveSummary(x.comparison) }}
                  </RouterLink>
                </template>
                <RouterLink v-if="others(row, c)" class="result muted" :to="`/structure/${encodeURIComponent(row.structure.recordId)}/${c}`">{{ cells(row, c).length ? '另有 ' : '' }}{{ others(row, c) }} 件没有共同用语</RouterLink>
              </template>
            </ElTableColumn>
            <ElTableColumn label="容易出的问题" min-width="180">
              <template #default="{ row }: { row: Row }">
                <div v-for="k in failures(row)" :key="k.recordId">{{ k.statement }}</div>
                <span v-if="!failures(row).length" class="muted">{{ row.disabledKinds.includes('failure_mode') ? '已停用' : '未录入' }}</span>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
        <p class="muted"><span class="dot dot--RED" />已授权有效　<span class="dot dot--YELLOW" />待查　<span class="dot dot--WHITE" />已失效　　只比字面，缺少技术特征的仍要看等同侵权</p>
      </template>
      <PageState v-else empty="还没有录入结构方案" />
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>

<style scoped>
.name { font-weight: 600; }
.matrix :deep(.el-table__cell:not(:first-child) .cell) { padding: 0 10px; }
small { margin-left: 4px; font-weight: 400; }
.result { display: block; color: var(--color-text-primary); }
.result.muted { color: var(--color-text-secondary); }
.result + .result { margin-top: 8px; }
.result b { display: block; font-weight: 600; white-space: nowrap; color: var(--color-warning-strong); }
.result.complete b { color: var(--color-danger-strong); }
.result.missing b { color: var(--color-text-heading); }
</style>
