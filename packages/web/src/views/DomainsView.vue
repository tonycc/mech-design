<script setup lang="ts">
import { ElMessageBox } from 'element-plus';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import DomainDialog, { type DomainEdit } from '../components/DomainDialog.vue';
import PageState from '../components/PageState.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { useAction } from '../lib/review.ts';
import { loadCatalog } from '../lib/state.ts';

type Domain = Api['domains'][number];
type Slot = Domain['slots'][number];
const router = useRouter();
const { data, error, loading, reload } = useApi<Api['domains']>(() => ({ path: 'domains' }));
const editing = ref<DomainEdit | null>(null);
const added = ref<{ name: string; unchecked: number } | null>(null);
const { busy, failure, act } = useAction();
/** 没保存也重新读取：可能已在别处改过。其他页面的名称来自目录，一并更新 */
const refresh = () => Promise.all([reload(), loadCatalog()]);

async function closed() {
  editing.value = null;
  const slot = added.value;
  added.value = null;
  void refresh();
  if (!slot?.unchecked) return;
  const go = await ElMessageBox.confirm(`有 ${slot.unchecked} 个以前入库的专利家族还没有按“${slot.name}”标注，已列入待处理`, '已增加部位', { confirmButtonText: '去补标', cancelButtonText: '关闭' }).then(() => true, () => false);
  if (go) void router.push('/review');
}

async function remove(d: Domain, s?: Slot) {
  const path = `domains/${encodeURIComponent(d.id)}${s ? `/slots/${encodeURIComponent(s.id)}` : ''}`;
  await act(() => saveApi('DELETE', path, {}), { title: s ? '删除部位' : '删除品类', message: `删除“${s?.name ?? d.name}”${!s && d.terms ? `和它的 ${d.terms} 条标准用语` : ''}，不能恢复`, button: '删除' });
  await refresh();
}
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="failure" type="error" :title="failure" role="alert" class="failure" @close="failure = ''" />
      <div class="filter-bar"><ElButton type="primary" class="add" @click="editing = { kind: 'domain' }">新增品类</ElButton></div>
      <PageState v-if="!data.length" empty="还没有品类" />
      <section v-for="d in data" :key="d.id" class="content-panel content-panel--flush" :aria-label="d.name">
        <div class="panel-header">
          <h2 class="panel-title">{{ d.name }}</h2><span class="mono muted">{{ d.id }}</span>
          <div class="row-actions tools">
            <button class="text-link" :aria-label="`改名 ${d.name}`" @click="editing = { kind: 'rename', domain: d.id, name: d.name }">改名</button>
            <button v-if="d.removable" class="text-link danger" :disabled="busy" :aria-label="`删除 ${d.name}`" @click="remove(d)">删除</button>
            <button class="text-link" :aria-label="`增加部位 ${d.name}`" @click="editing = { kind: 'slot', domain: d.id, domainName: d.name }">增加部位</button>
          </div>
        </div>
        <ElTable :data="d.slots" row-key="id" class="data-table">
          <ElTableColumn label="部位" prop="name" min-width="200" />
          <ElTableColumn label="编号" min-width="180"><template #default="{ row }: { row: Slot }"><span class="mono">{{ row.id }}</span></template></ElTableColumn>
          <ElTableColumn label="专利家族" width="110" align="right"><template #default="{ row }: { row: Slot }"><span class="tabular">{{ row.families }}</span></template></ElTableColumn>
          <ElTableColumn label="设计知识" width="110" align="right"><template #default="{ row }: { row: Slot }"><span class="tabular">{{ row.knowledge }}</span></template></ElTableColumn>
          <ElTableColumn label="操作" width="120" fixed="right">
            <template #default="{ row }: { row: Slot }">
              <div class="row-actions">
                <button class="text-link" :aria-label="`改名 ${row.name}`" @click="editing = { kind: 'rename', domain: d.id, slot: row.id, name: row.name }">改名</button>
                <button v-if="row.removable" class="text-link danger" :disabled="busy" :aria-label="`删除 ${row.name}`" @click="remove(d, row)">删除</button>
              </div>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
    </template>
    <DomainDialog v-if="editing" :edit="editing" @added="(name, unchecked) => { added = { name, unchecked }; }" @close="closed" />
  </div>
</template>

<style scoped>
.add { margin-left: auto; }
.failure { white-space: pre-line; }
.row-actions { display: flex; gap: 12px; }
.tools { margin-left: auto; }
.danger { color: var(--color-danger-strong); }
.text-link:disabled { cursor: default; opacity: .6; }
</style>
