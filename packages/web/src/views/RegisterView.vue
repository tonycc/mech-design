<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import LightTag from '../components/LightTag.vue';
import PageState from '../components/PageState.vue';
import RegisterDialog from '../components/RegisterDialog.vue';
import StatusTag from '../components/StatusTag.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { countryName } from '../lib/labels.ts';
import { usePages } from '../lib/pages.ts';

type Right = Api['register'][number];
type Row = Right & { countries: string[] };
const TABS = [
  { id: '', name: '疑似失效', statuses: ['INACTIVE_REPORTED'] },
  { id: 'unknown', name: '状态不明', statuses: ['UNKNOWN', 'PARSE_FAILED'] },
  { id: 'pending', name: '审查中', statuses: ['PENDING'] },
  { id: 'active', name: '有效', statuses: ['GRANTED_ACTIVE'] },
];
const route = useRoute();
const { data, error, loading, reload } = useApi<Api['register']>(() => ({ path: 'register' }));
/** 从待办点进来的只看那一件 */
const only = computed(() => String(route.query.at ?? ''));
/** 同一件专利里状态和查册都相同的国家合成一行 */
const tabs = computed(() => TABS.map((t) => {
  const rows = new Map<string, Row>();
  for (const r of data.value ?? []) {
    if (!t.statuses.includes(r.status) || (only.value && r.docId !== only.value)) continue;
    const key = JSON.stringify([r.docId, r.light, r.reason, r.check, r.pending]);
    const row = rows.get(key);
    if (row) row.countries.push(r.country);
    else rows.set(key, { ...r, countries: [r.country] });
  }
  return { ...t, rows: [...rows.values()] };
}));
/** 只看一件的，打开它所在的那一类 */
const tab = computed(() => tabs.value.find((t) => t.id === route.params.tab) ?? (only.value ? tabs.value.find((t) => t.rows.length) : undefined) ?? tabs.value[0]!);
const paged = usePages(() => tab.value.rows);
/** 只看一件时，没有内容的几类不列 */
const shown = computed(() => (only.value ? tabs.value.filter((t) => t.rows.length || t === tab.value) : tabs.value));
const keyOf = (r: Row) => `${r.docId}/${r.countries.join()}`;

const editing = ref<Row | null>(null);
const closed = () => {
  editing.value = null;
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <div class="status-tabs">
        <RouterLink v-for="t in shown" :key="t.id" class="status-tab" :class="{ active: t === tab }" replace :to="{ path: t.id ? `/register/${t.id}` : '/register', query: only ? { at: only } : {} }">{{ t.name }} <span class="tabular">{{ t.rows.length }}</span></RouterLink>
        <RouterLink v-if="only" class="all" to="/register">查看全部专利</RouterLink>
      </div>
      <section class="content-panel content-panel--flush">
        <ElTable :data="paged.rows" :row-key="keyOf" class="data-table" empty-text="没有这类专利">
          <ElTableColumn label="国家或地区" min-width="150">
            <template #default="{ row }: { row: Row }">
              <details v-if="row.countries.length > 6"><summary>{{ row.countries.length }} 个国家</summary>{{ row.countries.map(countryName).join('、') }}</details>
              <span v-else>{{ row.countries.map(countryName).join('、') }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="专利" min-width="150"><template #default="{ row }: { row: Row }"><RouterLink class="mono" :to="`/patent/${encodeURIComponent(row.docId)}`">{{ row.publication }}</RouterLink></template></ElTableColumn>
          <ElTableColumn label="状态" min-width="180"><template #default="{ row }: { row: Row }"><LightTag :light="row.light" :reason="row.reason" /></template></ElTableColumn>
          <ElTableColumn label="官方查册" min-width="240">
            <template #default="{ row }: { row: Row }">
              <div class="stack-cell">
                <template v-if="row.check"><span>{{ row.check.registerName }} <span class="mono">{{ row.check.queryRef }}</span></span><span class="muted">{{ row.check.by }} <span class="tabular">{{ row.check.on }}</span></span></template>
                <template v-if="row.pending"><span><StatusTag tone="info">{{ row.pending.result }}，待发布</StatusTag> {{ row.pending.registerName }} <span class="mono">{{ row.pending.queryRef }}</span></span><span class="muted">{{ row.pending.by }} <span class="tabular">{{ row.pending.on }}</span></span></template>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" width="100" fixed="right"><template #default="{ row }: { row: Row }"><button class="text-link" :aria-label="`登记结果 ${row.publication} ${row.countries.map(countryName).join('、')}`" @click="editing = row">登记结果</button></template></ElTableColumn>
        </ElTable>
        <ListPages :pages="paged" />
      </section>
    </template>
    <RegisterDialog v-if="editing" :doc-id="editing.docId" :publication="editing.publication" :publications="editing.publications" :countries="editing.countries" @saved="ElMessage.success('已保存，待发布')" @close="closed" />
  </div>
</template>

<style scoped>
details summary { cursor: pointer; }
.all { align-self: center; margin-left: auto; }
</style>
