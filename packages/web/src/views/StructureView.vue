<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import KnowledgeItem from '../components/KnowledgeItem.vue';
import LightTag from '../components/LightTag.vue';
import PageState from '../components/PageState.vue';
import HistoryLink from '../components/HistoryLink.vue';
import ReportError from '../components/ReportError.vue';
import RangeNote from '../components/RangeNote.vue';
import ScopeBar from '../components/ScopeBar.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName, KNOWLEDGE_KIND, VERDICT_NAME } from '../lib/labels.ts';
import { pageTitle, places, startsEmpty } from '../lib/state.ts';
import { canReview } from '../lib/review.ts';
import { decisiveTerms } from '../lib/verdict.ts';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
const country = computed(() => String(route.params.country ?? ''));
/** 链接里的国家可能不在已选地区里，也要一起查，否则会误显示库里没有专利 */
const asked = computed(() => [...new Set([...places.value, ...(country.value ? [country.value] : [])])]);
const { data, answered, error, loading, reload } = useApi<Api['structure']>(() => (id.value ? { path: `structures/${encodeURIComponent(id.value)}`, query: { countries: asked.value } } : null));
watch([data, country], () => { if (data.value) pageTitle.value = data.value.structure.statement; }, { flush: 'post' });

const tabs = computed(() => ['', ...asked.value]);
const choosing = startsEmpty();
const shown = computed(() => (country.value ? [country.value] : places.value));
const results = (c: string) => data.value?.results?.filter((r) => r.country === c && r.related) ?? [];
/** 与这种结构没有一个共同用语的家族，没有比对 */
const others = (c: string) => data.value?.results?.filter((r) => r.country === c && !r.related) ?? [];
const missing = computed(() => ['mechanism', 'baseline', 'material', 'tolerance'].filter((k) => !data.value?.related.some((r) => r.kind === k) && !data.value?.disabledKinds.some((d) => d === k)).map((k) => KNOWLEDGE_KIND[k]).join('、'));
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ReportError :target-id="data.structure.recordId" :label="data.structure.statement"><HistoryLink kind="knowledge" :record-id="data.structure.recordId" :label="data.structure.statement" /></ReportError>
      <p v-for="i in data.includes" :key="i.name">{{ i.name }}包括：{{ i.parts.join('、') }}</p>
      <ScopeBar v-if="choosing" />
      <RangeNote :stock="data.results && data.stock.filter((s) => shown.includes(s.country))" />
      <template v-if="data.results">
        <div class="status-tabs">
          <RouterLink v-for="c in tabs" :key="c" class="status-tab" :class="{ active: country === c }" replace :to="`/structure/${encodeURIComponent(id)}${c ? `/${c}` : ''}`">{{ c ? countryName(c) : '全部' }}</RouterLink>
        </div>
        <section v-for="c in shown" :key="c" class="content-panel content-panel--flush">
          <div class="panel-header">
            <h2 class="panel-title">{{ countryName(c) }}</h2>
          </div>
          <div v-for="r in results(c)" :key="r.docId" class="panel-item">
            <p class="line">
              <span v-if="r.comparison"><b>{{ VERDICT_NAME[r.comparison.verdict] }}</b>{{ decisiveTerms(r.comparison) ? `：${decisiveTerms(r.comparison)}` : '' }}</span>
              <LightTag :light="r.light" :reason="r.reason" />
              <RouterLink :to="`/patent/${encodeURIComponent(r.docId)}`" class="mono">{{ r.effectivePublication }}</RouterLink>
            </p>
            <template v-for="q in r.comparison?.claims ?? []" :key="q.claimNo">
              <RouterLink v-for="e in q.elements" :key="e.id" class="original quote" :lang="r.textLanguage" :to="`/patent/${encodeURIComponent(r.docId)}/${q.claimNo}`">{{ q.claimNo }}. {{ e.quote }}</RouterLink>
            </template>
            <p v-if="r.comparison?.notCompared.length" class="muted">没有参与比对：权利要求 {{ r.comparison.notCompared.join('、') }}</p>
          </div>
          <div v-if="!answered.includes(c)" class="panel-item muted">正在读取…</div>
          <template v-else>
            <details v-if="others(c).length" class="panel-item others">
              <summary>{{ others(c).length }} 件没有共同用语</summary>
              <p v-for="r in others(c)" :key="r.docId" class="line"><RouterLink :to="`/patent/${encodeURIComponent(r.docId)}`" class="mono">{{ r.effectivePublication }}</RouterLink><LightTag :light="r.light" :reason="r.reason" /><span>{{ r.title }}</span></p>
            </details>
            <div v-if="!results(c).length && !others(c).length" class="panel-item muted">库里没有专利</div>
          </template>
        </section>
        <p class="muted">只比字面，缺少技术特征的仍要看等同侵权</p>
      </template>
      <section v-if="data.related.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">设计知识</h2></div>
        <KnowledgeItem v-for="k in data.related" :key="k.recordId" :item="k" />
      </section>
      <p v-if="data.disabledKinds.length" class="muted">已停用：{{ data.disabledKinds.map((k) => KNOWLEDGE_KIND[k]).join('、') }}</p>
      <p v-if="missing" class="muted">未录入：{{ missing }}</p>
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>

<style scoped>
.line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; }
.quote { display: block; margin-top: 6px; color: var(--color-text-primary); }
.others summary { width: fit-content; color: var(--color-primary); cursor: pointer; }
.others .line { margin-top: 8px; }
</style>
