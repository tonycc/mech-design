<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import GapAlert from '../components/GapAlert.vue';
import KnowledgeItem from '../components/KnowledgeItem.vue';
import LightTag from '../components/LightTag.vue';
import MarkedText from '../components/MarkedText.vue';
import PageState from '../components/PageState.vue';
import ScopeBar from '../components/ScopeBar.vue';
import SearchBar from '../components/SearchBar.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName } from '../lib/labels.ts';
import { places, startsEmpty } from '../lib/state.ts';
import { GROUPS_PER_PAGE, usePages } from '../lib/pages.ts';

const route = useRoute();
const router = useRouter();
const choosing = startsEmpty();
const q = computed(() => String(route.query.q ?? '').trim());
const search = (text: string) => { void router.push(text ? { path: '/search', query: { q: text } } : '/kb'); };
const { data, error, loading, reload } = useApi<Api['search']>(() => (q.value ? { path: 'search', query: { q: q.value, countries: places.value } } : null));

const paged = usePages(() => data.value?.families ?? [], { size: GROUPS_PER_PAGE, reset: () => places.value });
const knowledge = usePages(() => data.value?.knowledge ?? [], { name: 'knowledge', size: GROUPS_PER_PAGE });

type Patent = Api['search']['families'][number]['patents'][number];
/** 同一件在各国的灯号和原因相同的合在一起 */
const lights = (p: Patent) => {
  const groups = new Map<string, { light: Patent['rights'][number]['light']; reason: string; countries: string[] }>();
  for (const { right, light, reason } of p.rights) {
    const key = `${light}${reason}`;
    const g = groups.get(key) ?? { light, reason, countries: [] };
    g.countries.push(countryName(right.country));
    groups.set(key, g);
  }
  return [...groups.values()];
};
const place = (e: NonNullable<Patent['excerpt']>) => (e.in === 'claim' ? `权利要求 ${e.claimNo}` : e.in === 'description' ? '说明书' : '');
const nothing = computed(() => data.value && !data.value.families.length && !data.value.knowledge.length && !data.value.structures.length && !data.value.symptoms.length);
</script>

<template>
  <div class="ops-page">
    <Teleport defer to="#page-search"><SearchBar label="搜索知识库" :text="q" @search="search" /></Teleport>
    <PageState v-if="error || (q && !data)" :loading="loading" :error="error" @retry="reload" />
    <template v-else-if="data">
      <p v-if="data.terms.length">同时查找：{{ data.terms.map((t) => t.name).join('、') }}</p>
      <ScopeBar v-if="choosing" />
      <GapAlert :gaps="data.uncovered" />
      <section v-if="data.structures.length || data.symptoms.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">结构与现象</h2></div>
        <div v-for="s in data.structures" :key="s.recordId" class="panel-item"><RouterLink :to="`/structure/${s.recordId}`"><MarkedText :text="s.statement" :words="data.highlight" /></RouterLink></div>
        <div v-for="s in data.symptoms" :key="s.id" class="panel-item"><RouterLink :to="{ path: '/failures', query: { q: s.name } }"><MarkedText :text="s.name" :words="data.highlight" /></RouterLink></div>
      </section>
      <section v-if="data.knowledge.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">设计知识</h2></div>
        <KnowledgeItem v-for="k in knowledge.rows" :key="k.recordId" :item="k" :words="data.highlight" />
        <ListPages :pages="knowledge" />
      </section>
      <section v-for="f in paged.rows" :key="f.familyId" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title"><MarkedText :text="f.title" :words="data.highlight" /></h2><span class="muted"><MarkedText :text="f.assigneeOrAuthor" :words="data.highlight" /></span></div>
        <ElTable :data="f.patents" class="data-table">
          <ElTableColumn label="专利" min-width="190"><template #default="{ row }: { row: Patent }"><div class="stack-cell"><span>{{ countryName(row.patent.country) }}</span><RouterLink class="mono" :to="`/patent/${encodeURIComponent(row.patent.docId)}${row.excerpt?.claimNo ? `/${row.excerpt.claimNo}` : ''}`">{{ row.patent.effectivePublication }}</RouterLink></div></template></ElTableColumn>
          <ElTableColumn label="状态" min-width="250">
            <template #default="{ row }: { row: Patent }"><div class="stack-cell"><div v-for="l in lights(row)" :key="l.light + l.reason"><LightTag :light="l.light" :reason="l.reason" /><span v-if="row.rights.length > 1" class="muted count" :title="l.countries.join('、')">{{ l.countries.length > 3 ? `${l.countries.length} 个国家` : l.countries.join('、') }}</span></div></div></template>
          </ElTableColumn>
          <ElTableColumn label="命中内容" min-width="420">
            <template #default="{ row }: { row: Patent }">
              <template v-if="row.excerpt">{{ place(row.excerpt) }}　<MarkedText v-if="row.excerpt.text" :text="row.excerpt.text" :words="data.highlight" /></template>
              <span v-else class="muted">{{ row.hits.length ? '名称或现象' : '同一家族' }}</span>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
      <ListPages :pages="paged" />
      <PageState v-if="nothing" empty="没有找到。可以换一个叫法，或用专利号搜索。" />
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>

<style scoped>
.count { margin-left: 8px; }
</style>
