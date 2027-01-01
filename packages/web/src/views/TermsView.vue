<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import TermDialog from '../components/TermDialog.vue';
import { type Api, useApi } from '../lib/api.ts';
import { usePages } from '../lib/pages.ts';
import { findTerms, type Term } from '../lib/terms.ts';

const { data, error, loading, reload } = useApi<Api['terms']>(() => ({ path: 'terms' }));
const route = useRoute();
const router = useRouter();
/** 条件写在地址里，从别的页面返回时还在 */
const asked = computed(() => {
  const of = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined) || undefined;
  return { q: of('q'), domain: of('domain') };
});
const q = ref('');
watch(() => asked.value.q, (now) => { q.value = now ?? ''; }, { immediate: true });
const find = (next: Partial<typeof asked.value> = {}) => void router.push({ path: '/terms', query: Object.fromEntries(Object.entries({ ...asked.value, q: q.value.trim(), ...next }).filter(([, v]) => v)) as Record<string, string> });
const domains = computed(() => [...new Map((data.value ?? []).map((t) => [t.domainId, t.domain]))].map(([id, name]) => ({ id, name })));
const paged = usePages(() => findTerms(data.value ?? [], asked.value));
/** 专利和文档放在一列里 */
const sourcesOf = (t: Term) => [
  ...t.patents.map((p) => ({ key: p.docId, text: p.publication, mono: true, to: `/patent/${encodeURIComponent(p.docId)}/${p.claimNo}` })),
  ...t.documents.map((d) => ({ key: d.recordId, text: d.label, mono: false, to: { path: '/knowledge', query: { at: d.recordId } } })),
];
const splitting = ref<Term | null>(null);
/** 没保存也重新读取：可能已在别处处理 */
const closed = () => {
  splitting.value = null;
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <form class="filter-bar" role="search" @submit.prevent="find()">
        <ElSelect :model-value="asked.domain ?? 'all'" aria-label="品类" class="domain" @change="(d: string) => find({ domain: d === 'all' ? undefined : d })"><ElOption value="all" label="全部品类" /><ElOption v-for="d in domains" :key="d.id" :value="d.id" :label="d.name" /></ElSelect>
        <ElInput v-model="q" type="search" clearable placeholder="名称或专利号" aria-label="查找" maxlength="60" class="search" @clear="find()" />
        <ElButton native-type="submit">查找</ElButton>
      </form>
      <section class="content-panel content-panel--flush">
        <ElTable :data="paged.rows" row-key="id" class="data-table" :empty-text="data.length ? '没有符合条件的标准用语' : '没有标准用语'">
          <ElTableColumn label="标准名称" prop="name" min-width="140" />
          <ElTableColumn label="其他名称" min-width="190"><template #default="{ row }: { row: Term }">{{ row.names.join('、') }}</template></ElTableColumn>
          <ElTableColumn label="品类" prop="domain" min-width="140" />
          <ElTableColumn label="来源" min-width="165">
            <template #default="{ row }: { row: Term }">
              <component :is="sourcesOf(row).length > 1 ? 'details' : 'div'">
                <summary v-if="sourcesOf(row).length > 1">{{ sourcesOf(row).length }} 件</summary>
                <div class="sources"><RouterLink v-for="s in sourcesOf(row)" :key="s.key" :class="{ mono: s.mono }" :to="s.to">{{ s.text }}</RouterLink></div>
              </component>
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" width="90" fixed="right"><template #default="{ row }: { row: Term }"><RouterLink v-if="row.splitting" to="/publish"><StatusTag tone="info">待发布</StatusTag></RouterLink><button v-else class="text-link" :aria-label="`拆开 ${row.name}`" @click="splitting = row">拆开</button></template></ElTableColumn>
        </ElTable>
        <ListPages :pages="paged" />
      </section>
    </template>
    <TermDialog v-if="splitting" :term="splitting" @close="closed" />
  </div>
</template>

<style scoped>
.search { width: 300px; }
.domain { width: 180px; }
.sources { display: grid; justify-items: start; gap: 4px; }
summary { cursor: pointer; color: var(--color-primary); }
details[open] .sources { margin-top: 6px; }
</style>
