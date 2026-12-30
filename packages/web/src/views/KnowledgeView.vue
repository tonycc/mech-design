<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import KnowledgeItem from '../components/KnowledgeItem.vue';
import ManualDialog from '../components/ManualDialog.vue';
import PageState from '../components/PageState.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { KNOWLEDGE_KIND } from '../lib/labels.ts';
import { can } from '../lib/session.ts';
import { catalog, domainName, loadCatalog } from '../lib/state.ts';
import { groupRows, usePages } from '../lib/pages.ts';

const route = useRoute();
const router = useRouter();
const kind = computed(() => String(route.params.kind ?? ''));
const { data, error, loading, reload } = useApi<Api['knowledge']>(() => ({ path: 'knowledge' }));
const kinds = computed(() => Object.keys(KNOWLEDGE_KIND).filter((k) => data.value?.some((r) => r.kind === k)));
const items = computed(() => catalog.value!.domains.flatMap((d) => (data.value ?? []).filter((r) => r.domainId === d.id && (!kind.value || r.kind === kind.value))));
const paged = usePages(() => items.value, { at: (r) => r.recordId === route.query.at });
const groups = computed(() => groupRows(paged.rows, (r) => r.domainId).map(({ key, rows }) => ({ id: key, name: domainName(key), items: rows })));

const adding = ref(false);
async function saved(to: string) {
  ElMessage.success('已保存');
  await Promise.all([reload(), loadCatalog(), router.push(`/knowledge/${to}`)]);
}

// 从任务页点进来的，滚动到那一条
let sought = false;
watch(data, async () => {
  if (sought || !data.value || !route.query.at) return;
  sought = true;
  await nextTick();
  document.getElementById(String(route.query.at))?.scrollIntoView({ block: 'center' });
});
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <div class="tab-bar">
      <div class="status-tabs">
        <RouterLink class="status-tab" :class="{ active: !kind }" to="/knowledge">全部</RouterLink>
        <RouterLink v-for="k in kinds" :key="k" class="status-tab" :class="{ active: kind === k }" :to="`/knowledge/${k}`">{{ KNOWLEDGE_KIND[k] }}</RouterLink>
      </div>
      <div v-if="catalog?.collection && can('manage')" class="tab-end"><ElButton type="primary" @click="adding = true">录入</ElButton></div>
      </div>
      <section v-for="g in groups" :key="g.id" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ g.name }}</h2></div>
        <KnowledgeItem v-for="k in g.items" :id="k.recordId" :key="k.recordId" :item="k" />
      </section>
      <ListPages :pages="paged" />
      <PageState v-if="!groups.length" empty="未录入" />
    </template>
    <ManualDialog v-if="adding" :kind="kind" @saved="saved" @close="adding = false" />
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>
