<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import GapAlert from '../components/GapAlert.vue';
import KnowledgeItem from '../components/KnowledgeItem.vue';
import PageState from '../components/PageState.vue';
import ScopeBar from '../components/ScopeBar.vue';
import SearchBar from '../components/SearchBar.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { catalog, places, startsEmpty } from '../lib/state.ts';
import { usePages } from '../lib/pages.ts';

const route = useRoute();
const router = useRouter();
const choosing = startsEmpty();
const q = computed(() => String(route.query.q ?? '').trim());
const search = (text: string) => { void router.push({ path: '/failures', query: text ? { q: text } : {} }); };
const symptoms = computed(() => catalog.value!.domains.flatMap((d) => d.symptoms));
const { data, error, loading, reload } = useApi<Api['failures']>(() => (q.value ? { path: 'failures', query: { q: q.value, countries: places.value } } : null));
const modes = usePages(() => data.value?.failureModes ?? []);
const families = usePages(() => data.value?.families ?? [], { name: 'families', reset: () => places.value });
</script>

<template>
  <div class="ops-page">
    <section class="content-panel find">
      <SearchBar label="描述现象" :text="q" @search="search" />
      <div v-if="symptoms.length" class="chips"><button v-for="s in symptoms" :key="s.id" class="chip" :aria-pressed="q === s.name" @click="search(s.name)">{{ s.name }}</button></div>
    </section>
    <PageState v-if="error || (q && !data)" :loading="loading" :error="error" @retry="reload" />
    <template v-else-if="data">
      <ScopeBar v-if="choosing" />
      <GapAlert :gaps="data.uncovered" />
      <section v-if="data.failureModes.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">失效模式</h2></div>
        <KnowledgeItem v-for="k in modes.rows" :key="k.recordId" :item="k">
          <p v-if="k.structures.length" class="structures">涉及的结构：<template v-for="(s, i) in k.structures" :key="s.recordId">{{ i ? '、' : '' }}<RouterLink :to="`/structure/${s.recordId}`">{{ s.statement }}</RouterLink></template></p>
        </KnowledgeItem>
        <ListPages :pages="modes" />
      </section>
      <PageState v-else empty="没有找到相关的失效模式，不代表没有问题" />
      <section v-if="data.families.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">相关专利</h2></div>
        <div v-for="f in families.rows" :key="f.familyId" class="panel-item"><RouterLink :to="`/family/${encodeURIComponent(f.familyId)}`">{{ f.title }}</RouterLink>　<span class="muted">{{ f.assigneeOrAuthor }}</span></div>
        <ListPages :pages="families" />
      </section>
      <p class="muted">未录入：复测步骤、历史故障案例</p>
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>

<style scoped>
.find { display: grid; gap: 12px; }
.structures { margin-top: 8px; }
</style>
