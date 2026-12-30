<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import PageState from '../components/PageState.vue';
import TermDialog from '../components/TermDialog.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { loadCatalog } from '../lib/state.ts';
import { groupRows, usePages } from '../lib/pages.ts';
import { useSought } from '../lib/sought.ts';

type Candidate = Api['terms']['candidates'][number];
type Term = Api['terms']['domains'][number]['terms'][number];
const { data, error, loading, reload } = useApi<Api['terms']>(() => ({ path: 'terms' }));
const route = useRoute();
/** 待办按品类列，指到这个品类的第一个候选用语 */
const sought = computed(() => data.value?.candidates.find((c) => `terms-${c.domainId}` === route.query.at));
const candidates = usePages(() => data.value?.candidates ?? [], { name: 'candidates', at: (c) => c.id === sought.value?.id });
useSought(data);
const paged = usePages(() => (data.value?.domains ?? []).flatMap((d) => d.terms.map((term) => ({ id: d.id, name: d.name, term }))));
const groups = computed(() => groupRows(paged.rows, (r) => r.id).map(({ key, rows }) => ({ id: key, name: rows[0]!.name, terms: rows.map((r) => r.term) })));
const editing = ref<Candidate | null>(null);
/** 没保存也重新读取：可能已在别处处理。其他页面的用语名称来自目录，一并更新 */
const closed = () => {
  editing.value = null;
  void reload();
  void loadCatalog();
};
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <section class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">候选</h2></div>
        <ElTable :data="candidates.rows" row-key="id" class="data-table" empty-text="没有候选用语">
          <ElTableColumn label="用语" min-width="200"><template #default="{ row }: { row: Candidate }"><span :id="row === sought ? `terms-${row.domainId}` : undefined">{{ row.name }}</span></template></ElTableColumn>
          <ElTableColumn label="品类" prop="domain" min-width="130" />
          <ElTableColumn label="来源" min-width="260">
            <template #default="{ row }: { row: Candidate }">
              <div class="stack-cell"><RouterLink v-for="s in row.sources" :key="`${s.docId}/${s.claimNo}`" :to="`/patent/${encodeURIComponent(s.docId)}/${s.claimNo}`"><span class="mono">{{ s.publication }}</span> 权利要求 {{ s.claimNo }}</RouterLink><RouterLink v-for="d in row.documents" :key="d.recordId" :to="{ path: '/knowledge', query: { at: d.recordId } }">{{ d.label }}</RouterLink></div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" width="70" fixed="right"><template #default="{ row }: { row: Candidate }"><button class="text-link" :aria-label="`处理 ${row.name}`" @click="editing = row">处理</button></template></ElTableColumn>
        </ElTable>
        <ListPages :pages="candidates" />
      </section>
      <section v-for="d in groups" :key="d.id" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ d.name }}</h2></div>
        <ElTable :data="d.terms" row-key="id" class="data-table">
          <ElTableColumn label="用语" prop="name" min-width="260" />
          <ElTableColumn label="同义叫法" min-width="200"><template #default="{ row }: { row: Term }">{{ row.synonyms.join('、') }}</template></ElTableColumn>
          <ElTableColumn label="包含的零件" min-width="200"><template #default="{ row }: { row: Term }">{{ row.includes.join('、') }}</template></ElTableColumn>
        </ElTable>
      </section>
      <ListPages :pages="paged" />
    </template>
    <TermDialog v-if="editing" :term="editing" @close="closed" />
  </div>
</template>
