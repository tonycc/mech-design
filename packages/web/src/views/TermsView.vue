<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageState from '../components/PageState.vue';
import TermDialog from '../components/TermDialog.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { domains, loadCatalog } from '../lib/state.ts';
import { groupRows, usePages } from '../lib/pages.ts';
import { type Candidate, type CandidateGroup, type CandidateRow, groupCandidates } from '../lib/terms.ts';

type Term = Api['terms']['domains'][number]['terms'][number];
const { data, error, loading, reload } = useApi<Api['terms']>(() => ({ path: 'terms' }));
const route = useRoute();
const router = useRouter();
/** 条件写在地址里，从别的页面返回时还在 */
const asked = computed(() => {
  const of = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined) || undefined;
  return { q: of('q'), kind: of('kind'), domain: of('domain') };
});
const q = ref('');
watch(() => asked.value.q, (now) => { q.value = now ?? ''; }, { immediate: true });
const find = (next: Partial<typeof asked.value> = {}) => void router.push({ path: '/terms', query: Object.fromEntries(Object.entries({ ...asked.value, q: q.value.trim(), ...next }).filter(([, v]) => v)) as Record<string, string> });

const kinds = computed(() => [...new Set([...(data.value?.candidates ?? []).map((c) => c.kind as string), ...(asked.value.kind ? [asked.value.kind] : [])])]);
const found = computed(() => groupCandidates(data.value?.candidates ?? [], asked.value));
const candidates = usePages(() => found.value.groups, { name: 'candidates' });
/** 默认收起；写了要找什么的，找到的直接展开 */
const toggled = reactive(new Map<string, boolean>());
// 地址里还有页码，翻页时条件没有变
watch(() => JSON.stringify(asked.value), () => toggled.clear());
const isOpen = (g: CandidateGroup) => toggled.get(g.key) ?? Boolean(asked.value.q);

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
      <form class="filter-bar" role="search" @submit.prevent="find()">
        <ElInput v-model="q" type="search" clearable placeholder="候选用语或专利号" aria-label="查找" maxlength="60" class="search" @clear="find()" />
        <ElSelect :model-value="asked.domain ?? 'all'" aria-label="品类" class="domain" @change="(d: string) => find({ domain: d === 'all' ? undefined : d })"><ElOption value="all" label="全部品类" /><ElOption v-for="d in domains" :key="d.id" :value="d.id" :label="d.name" /></ElSelect>
        <ElSelect :model-value="asked.kind ?? 'all'" aria-label="类型" class="kind" @change="(k: string) => find({ kind: k === 'all' ? undefined : k })"><ElOption value="all" label="全部类型" /><ElOption v-for="k in kinds" :key="k" :value="k" :label="k" /></ElSelect>
        <ElButton native-type="submit">查找</ElButton>
      </form>
      <section class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">候选</h2><span class="muted tabular">{{ found.total }}</span></div>
        <div v-for="g in candidates.rows" :key="g.key" class="group">
          <button class="fold" :aria-expanded="isOpen(g)" @click="toggled.set(g.key, !isOpen(g))"><b>{{ g.name }}</b><span class="muted">{{ g.domain }}</span><span class="muted tabular panel-end">{{ g.rows.length }} 个</span></button>
          <ElTable v-if="isOpen(g)" :data="g.rows" :row-key="(r: CandidateRow) => r.term.id" class="data-table">
            <ElTableColumn label="用语" min-width="220"><template #default="{ row }: { row: CandidateRow }">{{ row.term.name }}</template></ElTableColumn>
            <ElTableColumn label="类型" prop="term.kind" width="100" />
            <ElTableColumn label="来源" min-width="320">
              <template #default="{ row }: { row: CandidateRow }">
                <div class="sources"><RouterLink v-for="s in row.sources" :key="s.docId" class="mono" :to="`/patent/${encodeURIComponent(s.docId)}/${s.claimNo}`">{{ s.publication }}</RouterLink><RouterLink v-for="d in row.documents" :key="d.recordId" :to="{ path: '/knowledge', query: { at: d.recordId } }">{{ d.label }}</RouterLink></div>
              </template>
            </ElTableColumn>
            <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: CandidateRow }"><button class="text-link" :aria-label="`处理 ${row.term.name}`" @click="editing = row.term">处理</button></template></ElTableColumn>
          </ElTable>
        </div>
        <p v-if="!found.total" class="empty">{{ data.candidates.length ? '没有符合条件的候选用语' : '没有候选用语' }}<template v-if="data.pending">，<RouterLink to="/publish">另有 {{ data.pending }} 个已处理，等待发布</RouterLink></template></p>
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

<style scoped>
.search { width: 300px; }
.domain { width: 180px; }
.kind { width: 130px; }
.empty { margin: 0; padding: 32px 16px; color: var(--color-text-secondary); text-align: center; }
.sources { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.group + .group { border-top: 1px solid var(--color-border); }
.fold { display: flex; width: 100%; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 13px 16px; border: 0; color: var(--color-text-primary); background: none; cursor: pointer; text-align: left; }
.fold::before { content: "›"; width: 10px; color: var(--color-text-secondary); }
.fold[aria-expanded="true"]::before { transform: rotate(90deg); }
.fold:hover { background: var(--color-bg-subtle); }
.fold:focus-visible { outline-offset: -2px; }
.fold b { font-weight: 500; }
</style>
