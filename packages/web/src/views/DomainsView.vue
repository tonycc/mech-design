<script setup lang="ts">
import { ElMessageBox } from 'element-plus';
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import DomainDialog, { type DomainEdit } from '../components/DomainDialog.vue';
import MarkedText from '../components/MarkedText.vue';
import PageState from '../components/PageState.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { type Asked, PAGE_SIZE, pickDomains } from '../lib/domains.ts';
import { useAction } from '../lib/review.ts';
import { loadCatalog } from '../lib/state.ts';

type Domain = Api['domains'][number];
type Slot = Domain['slots'][number];
const route = useRoute();
const router = useRouter();
const { data, error, loading, reload } = useApi<Api['domains']>(() => ({ path: 'domains' }));
/** 条件和选中的品类写在地址里，从别的页面返回时还在 */
const asked = computed<Asked>(() => {
  const of = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined) || undefined;
  return { q: of('q'), has: of('has'), page: of('page'), id: of('id') };
});
const q = ref('');
watch(() => asked.value.q, (now) => { q.value = now ?? ''; }, { immediate: true });
const words = computed(() => (asked.value.q ? [asked.value.q] : []));
const shown = computed(() => pickDomains(data.value ?? [], asked.value));
const current = computed(() => shown.value.current);
const query = (next: Asked) => ({ path: '/domains', query: Object.fromEntries(Object.entries(next).filter(([, v]) => v)) as Record<string, string> });
const find = (has = asked.value.has) => void router.push(query({ q: q.value.trim(), has }));
/** 换页或换品类，不另记一步 */
const show = (next: Pick<Asked, 'page' | 'id'>) => router.replace(query({ q: asked.value.q, has: asked.value.has, ...next }));

const detail = ref<HTMLElement>();
async function pick(id: string) {
  await show({ id });
  await nextTick();
  // 窄屏时部位在列表下方
  if (matchMedia('(max-width: 820px)').matches) detail.value?.scrollIntoView();
}

const editing = ref<DomainEdit | null>(null);
const created = ref('');
const added = ref<{ name: string; unchecked: number } | null>(null);
const { busy, failure, act } = useAction();
/** 没保存也重新读取：可能已在别处改过。其他页面的名称来自目录，一并更新 */
const refresh = () => Promise.all([reload(), loadCatalog()]);

async function closed() {
  editing.value = null;
  const [slot, domain] = [added.value, created.value];
  added.value = null;
  created.value = '';
  const refreshed = refresh();
  if (domain) {
    const at = route.fullPath;
    await refreshed;
    // 其间去了别处的，不拉回来
    if (route.fullPath === at) {
      // 清掉条件，否则可能看不到刚增加的
      q.value = '';
      await router.replace(query({ id: domain }));
    }
  }
  if (!slot?.unchecked) return;
  const go = await ElMessageBox.confirm(`有 ${slot.unchecked} 个以前入库的专利家族还没有按“${slot.name}”标注，已列入待处理`, '已增加部位', { confirmButtonText: '去补标', cancelButtonText: '关闭' }).then(() => true, () => false);
  if (go) void router.push('/review');
}

async function remove(d: Domain, s?: Slot) {
  const path = `domains/${encodeURIComponent(d.id)}${s ? `/slots/${encodeURIComponent(s.id)}` : ''}`;
  const { page } = shown.value;
  const at = route.fullPath;
  const done = await act(() => saveApi('DELETE', path, {}), { title: s ? '删除部位' : '删除品类', message: `删除“${s?.name ?? d.name}”${!s && d.terms ? `和它的 ${d.terms} 条标准用语` : ''}，不能恢复`, button: '删除' });
  await refresh();
  // 留在原来那一页；其间去了别处的，不拉回来
  if (done && !s && route.fullPath === at) await show({ page: String(page) });
}
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="failure" type="error" :title="failure" role="alert" class="failure" @close="failure = ''" />
      <form class="filter-bar" role="search" @submit.prevent="find()">
        <ElInput v-model="q" type="search" clearable placeholder="品类、部位名称或编号" aria-label="查找" maxlength="40" class="search" @clear="find()" />
        <ElSelect :model-value="asked.has ?? 'all'" aria-label="内容" class="has" @change="(has: string) => find(has === 'all' ? '' : has)"><ElOption value="all" label="全部品类" /><ElOption value="yes" label="有内容" /><ElOption value="no" label="没有内容" /></ElSelect>
        <ElButton native-type="submit">查找</ElButton>
      </form>
      <div class="split">
        <section class="content-panel content-panel--flush" aria-label="品类">
          <div class="panel-header">
            <h2 class="panel-title">品类</h2><span class="muted tabular">{{ shown.total }}</span>
            <ElButton class="tools" @click="editing = { kind: 'domain' }">新增品类</ElButton>
          </div>
          <div v-if="shown.rows.length">
            <button v-for="d in shown.rows" :key="d.id" class="pick" :aria-current="d.id === current?.id" @click="pick(d.id)"><MarkedText :text="d.name" :words="words" /></button>
          </div>
          <p v-else class="empty">{{ data.length ? '没有符合条件的品类' : '还没有品类' }}</p>
          <div v-if="shown.total > PAGE_SIZE" class="pages"><ElPagination layout="prev, pager, next" :pager-count="5" :page-size="PAGE_SIZE" :total="shown.total" :current-page="shown.page" @current-change="(page: number) => show({ page: String(page) })" /></div>
        </section>
        <section v-if="current" ref="detail" class="content-panel content-panel--flush detail" :aria-label="current.name">
          <div class="panel-header">
            <h2 class="panel-title"><MarkedText :text="current.name" :words="words" /></h2><span class="mono muted"><MarkedText :text="current.id" :words="words" /></span>
            <div class="row-actions tools">
              <button class="text-link" :aria-label="`改名 ${current.name}`" @click="editing = { kind: 'rename', domain: current.id, name: current.name }">改名</button>
              <button v-if="current.removable" class="text-link danger" :disabled="busy" :aria-label="`删除 ${current.name}`" @click="remove(current)">删除</button>
              <ElButton :aria-label="`增加部位 ${current.name}`" @click="editing = { kind: 'slot', domain: current.id, domainName: current.name }">增加部位</ElButton>
            </div>
          </div>
          <ElTable :data="current.slots" row-key="id" class="data-table">
            <ElTableColumn label="部位" min-width="160"><template #default="{ row }: { row: Slot }"><MarkedText :text="row.name" :words="words" /></template></ElTableColumn>
            <ElTableColumn label="编号" min-width="160"><template #default="{ row }: { row: Slot }"><span class="mono"><MarkedText :text="row.id" :words="words" /></span></template></ElTableColumn>
            <ElTableColumn label="专利家族" width="110" align="right"><template #default="{ row }: { row: Slot }"><span class="tabular">{{ row.families }}</span></template></ElTableColumn>
            <ElTableColumn label="设计知识" width="110" align="right"><template #default="{ row }: { row: Slot }"><span class="tabular">{{ row.knowledge }}</span></template></ElTableColumn>
            <ElTableColumn label="操作" width="120" fixed="right">
              <template #default="{ row }: { row: Slot }">
                <div class="row-actions">
                  <button class="text-link" :aria-label="`改名 ${row.name}`" @click="editing = { kind: 'rename', domain: current.id, slot: row.id, name: row.name }">改名</button>
                  <button v-if="row.removable" class="text-link danger" :disabled="busy" :aria-label="`删除 ${row.name}`" @click="remove(current, row)">删除</button>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
      </div>
    </template>
    <DomainDialog v-if="editing" :edit="editing" @created="(id) => { created = id; }" @added="(name, unchecked) => { added = { name, unchecked }; }" @close="closed" />
  </div>
</template>

<style scoped>
.search { width: 300px; }
.has { width: 130px; }
.failure { white-space: pre-line; }
.split { display: grid; grid-template-columns: 300px minmax(0, 1fr); align-items: start; gap: var(--spacing-section); }
.detail { position: sticky; top: 62px; scroll-margin-top: 62px; }
.pick { display: block; width: 100%; padding: 9px 16px; border: 0; color: var(--color-text-primary); background: none; cursor: pointer; overflow-wrap: anywhere; text-align: left; }
.pick:hover { background: var(--color-bg-subtle); }
.pick[aria-current="true"] { color: var(--color-primary); background: var(--color-primary-light); font-weight: 500; }
.pick:focus-visible { outline-offset: -2px; }
.empty { padding: 32px 16px; color: var(--color-text-secondary); text-align: center; }
.pages { display: flex; justify-content: center; padding: 8px; border-top: 1px solid var(--color-border); }
.row-actions { display: flex; align-items: center; gap: 12px; }
.tools { margin-left: auto; }
.danger { color: var(--color-danger-strong); }
.text-link:disabled { cursor: default; opacity: .6; }
@media (max-width: 820px) {
  .split { grid-template-columns: minmax(0, 1fr); }
  .detail { position: static; }
}
</style>
