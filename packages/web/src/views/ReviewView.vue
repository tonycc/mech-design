<script setup lang="ts">
import type { ConfirmedKind } from '@mech-design/shared';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import JobTable from '../components/JobTable.vue';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import PendingBar from '../components/PendingBar.vue';
import PendingConclusion from '../components/PendingConclusion.vue';
import PendingKinds from '../components/PendingKinds.vue';
import PendingRepeat from '../components/PendingRepeat.vue';
import PendingVersions from '../components/PendingVersions.vue';
import PickList from '../components/PickList.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { kindsOn, usePolling } from '../lib/jobs.ts';
import { currentWording, REVIEW_ACTION } from '../lib/labels.ts';
import { groupRows, useWantedPage } from '../lib/pages.ts';
import { nextOf, type Pending, PENDING_GROUPS, type PendingGroup, pendingOf } from '../lib/pending.ts';
import { useAction } from '../lib/review.ts';

type Review = Api['review'];
type Label = Review['labels'][number];
type Handled = Api['handled']['rows'][number];

const route = useRoute();
const router = useRouter();
const tab = computed(() => String(route.params.tab ?? ''));
const { data, error, loading, reload } = useApi<Review>(() => ({ path: 'review' }));
usePolling(() => Boolean(data.value?.missing.some((m) => m.job) || data.value?.labels.some((l) => l.job)), () => loading.value, reload);
const { wanted, show } = useWantedPage();
const { data: handled, error: unread, loading: reading, reload: readHandled } = useApi<Api['handled']>(() => (tab.value === 'handled' ? { path: 'review/handled', query: { page: wanted.value } } : null));
const { busy, failure, act } = useAction();

const all = computed(() => (data.value ? pendingOf(data.value) : []));
const groups = computed(() => groupRows(all.value, (p) => p.group));
/** 地址里写明的那一条；没有写明，或已经不在了，就是第一条 */
const at = computed(() => (typeof route.query.at === 'string' ? route.query.at : ''));
const sought = computed(() => all.value.find((p) => p.at.includes(at.value)));
const current = computed(() => sought.value ?? all.value[0]);
/** 刚处理完的，写在上方 */
const done = ref('');
const gone = computed(() => Boolean(at.value && data.value && !tab.value && !sought.value && !done.value && !loading.value));

const detail = ref<HTMLElement>();
const go = (p: Pending | undefined, replace = false) => router[replace ? 'replace' : 'push']({ path: '/review', query: p ? { at: p.at[0] } : {} });
/** 窄屏上下排列，选了以后滚动到明细 */
const toDetail = async () => { await nextTick(); if (window.innerWidth <= 820) detail.value?.scrollIntoView(); };
async function open(p: Pending) {
  done.value = '';
  failure.value = '';
  await go(p);
  await toDetail();
}
// 左侧跟着滚动到当前这一条
const list = ref<HTMLElement>();
watch([list, () => current.value?.at[0]], () => {
  const [box, item] = [list.value, list.value?.querySelector<HTMLElement>('[aria-current="true"]')];
  if (!box || !item) return;
  const [outer, inner] = [box.getBoundingClientRect(), item.getBoundingClientRect()];
  if (inner.top < outer.top || inner.bottom > outer.bottom) box.scrollTop += inner.top - outer.top - outer.height / 3;
}, { flush: 'post' });
// 从待办等处点进来的
watch(() => Boolean(data.value), (ready) => { if (ready && at.value && !tab.value) void toDetail(); }, { flush: 'post' });

/** 处理一条：成功后接着显示下一条；还要等任务做完的留在原处 */
let left = false;
onBeforeUnmount(() => { left = true; });
async function run(p: Pending, work: () => Promise<unknown>, said: string) {
  done.value = '';
  const before = all.value;
  const from = route.fullPath;
  const ok = await act(work);
  if (left) return;
  await reload();
  // 保存期间去了别处的，不拉回来
  if (!ok || left || route.fullPath !== from) return;
  const next = all.value.some((x) => x.at[0] === p.at[0]) ? p : nextOf(before, p);
  done.value = `${said}：${p.title}`;
  await go(all.value.find((x) => x.at[0] === next?.at[0]), true);
  await toDetail();
}
const patentPath = (docId: string) => `patents/${encodeURIComponent(docId)}`;
const link = (docId: string) => `/patent/${encodeURIComponent(docId)}`;
const QUEUED = '已排队，可在“处理任务”里查看';
type Of<T extends Pending['type']> = Extract<Pending, { type: T }>;
const saveKinds = (p: Of<'kinds'>, kinds: { claimNo: number; kind: ConfirmedKind }[]) => run(p, () => saveApi('PUT', `${patentPath(p.item.docId)}/claim-kinds`, { version: p.item.version, kinds }), '已保存');
const save = (p: Of<'conclusions'>, edit: object, said: string) => run(p, () => saveApi('PUT', `conclusions/${p.item.id}`, { ...edit, version: p.item.version }), said);
const drop = (p: Of<'conclusions'>, said = '没有收录') => run(p, () => saveApi('POST', `conclusions/${p.item.id}/drop`, { version: p.item.version }), said);
const split = (p: Of<'split'>) => run(p, () => saveApi('POST', `${patentPath(p.item.docId)}/split`, { version: p.item.version }), QUEUED);
const refetch = (p: Of<'missing'>) => run(p, () => saveApi('POST', `${patentPath(p.item.docId)}/refetch`, {}), QUEUED);
const label = (p: Of<'labels'>) => run(p, () => saveApi('POST', `domains/${encodeURIComponent(p.item.domain)}/label`, {}), QUEUED);
const slots = ref<string[]>([]);
watch(() => current.value?.at[0], () => { slots.value = []; });
const place = (p: Of<'slots'>) => run(p, () => saveApi('PUT', `unplaced/${encodeURIComponent(p.item.familyId)}/slots`, { slots: slots.value }), QUEUED);
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink class="status-tab" :class="{ active: !tab }" to="/review">待处理{{ all.length ? ` ${all.length}` : '' }}</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'jobs' }" to="/review/jobs">处理任务</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'handled' }" to="/review/handled">处理记录</RouterLink>
    </div>
    <JobTable v-if="tab === 'jobs'" :kinds="kindsOn('review')" name="内容" empty="还没有重新拆解或补标过" />
    <PageState v-else-if="tab === 'handled' && (unread || !handled)" :loading="reading" :error="unread" @retry="readHandled" />
    <section v-else-if="tab === 'handled' && handled" class="content-panel content-panel--flush">
      <ElTable :data="handled.rows" row-key="id" class="data-table" empty-text="没有处理记录">
        <ElTableColumn label="内容" min-width="320" prop="title" />
        <ElTableColumn label="处理" min-width="220"><template #default="{ row }: { row: Handled }"><div class="stack-cell"><span>{{ REVIEW_ACTION[row.action] }}</span><span v-if="row.detail" class="muted">{{ row.detail }}</span></div></template></ElTableColumn>
        <ElTableColumn label="处理人" width="140" prop="handledBy" />
        <ElTableColumn label="日期" width="130"><template #default="{ row }: { row: Handled }"><span class="tabular">{{ row.handledOn }}</span></template></ElTableColumn>
      </ElTable>
      <ListPages :pages="{ ...handled, show }" />
    </section>
    <PageState v-else-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <template v-if="!current">
        <ElAlert v-if="done" type="success" :title="done" :closable="false" role="status" />
        <PageState empty="没有待处理的内容" />
      </template>
      <div v-else class="split">
        <nav ref="list" class="content-panel content-panel--flush todo" aria-label="待处理的内容">
          <section v-for="g in groups" :key="g.key">
            <h2>{{ PENDING_GROUPS[g.key as PendingGroup] }}<span class="tabular">{{ g.rows.length }}</span></h2>
            <div class="rows"><button v-for="p in g.rows" :key="p.at[0]" class="pick" :aria-current="p.at[0] === current.at[0]" :disabled="busy" @click="open(p)">{{ p.title }}</button></div>
          </section>
        </nav>
        <div ref="detail" class="detail">
          <ElAlert v-if="done" type="success" :title="done" :closable="false" role="status" />
          <ElAlert v-else-if="gone" type="warning" :closable="false" title="要看的那一条已经处理过，或不用再处理" />
          <section class="content-panel content-panel--flush" :aria-label="current.title">
            <div class="panel-header">
              <h2 class="panel-title">{{ current.title }}</h2>
              <a v-if="current.type === 'slots'" class="panel-end" :href="`https://patents.google.com/patent/${encodeURIComponent(current.item.request)}`" target="_blank" rel="noopener noreferrer">查看来源</a>
              <RouterLink v-else-if="current.type === 'labels' && current.item.job" class="panel-end" :to="`/jobs/${current.item.job}`">正在补标</RouterLink>
              <RouterLink v-else-if="current.type === 'kinds' || current.type === 'split' || current.type === 'missing'" class="panel-end" :to="link(current.item.docId)" target="_blank" rel="noopener">查看专利</RouterLink>
            </div>
            <PendingKinds v-if="current.type === 'kinds'" :key="`${current.at[0]} ${current.version}`" :item="current.item" :hints="data.hints.kinds[current.item.docId]" :busy="busy" :failure="failure" @save="(kinds) => saveKinds(current as Of<'kinds'>, kinds)" />
            <template v-else-if="current.type === 'conclusions'">
              <PendingVersions v-if="current.group === 'versions'" :key="`${current.at[0]} ${current.version}`" :item="current.item" :busy="busy" :failure="failure" @save="(edit, said) => save(current as Of<'conclusions'>, edit, said)" @drop="drop(current as Of<'conclusions'>)" />
              <PendingRepeat v-else-if="current.group === 'repeat'" :key="`${current.at[0]} ${current.version} ${current.item.twin?.hash}`" :item="current.item" :busy="busy" :failure="failure" @save="(edit, said) => save(current as Of<'conclusions'>, edit, said)" @drop="(said) => drop(current as Of<'conclusions'>, said)" />
              <PendingConclusion v-else :key="`${current.at[0]} ${current.version} ${current.group}`" :item="current.item" :hint="current.hint" :busy="busy" :failure="failure" @save="(edit, said) => save(current as Of<'conclusions'>, edit, said)" @drop="(said) => drop(current as Of<'conclusions'>, said)" />
            </template>
            <template v-else-if="current.type === 'slots'">
              <div class="panel-item muted">{{ currentWording(current.item.reason) }}</div>
              <div v-if="current.item.claim" class="panel-item original" :lang="current.item.claim.language">{{ current.item.claim.text }}</div>
              <PickList v-model="slots" :options="current.item.slots.map((s) => ({ value: s.id, name: s.name }))" label="部位" multiple />
              <PendingBar :failure="failure"><ElButton type="primary" :disabled="busy || !slots.length" @click="place(current as Of<'slots'>)">保存并发布</ElButton></PendingBar>
            </template>
            <template v-else-if="current.type === 'split'">
              <div class="panel-item">{{ currentWording(current.item.splitProblem ?? '还没有拆解') }}</div>
              <PendingBar :failure="failure"><ElButton type="primary" :disabled="busy" @click="split(current as Of<'split'>)">重新拆解</ElButton></PendingBar>
            </template>
            <template v-else-if="current.type === 'missing'">
              <div class="panel-item stack-cell"><span>{{ current.item.reason }}</span><span v-if="current.item.tried && current.item.tried !== current.item.reason" class="muted">{{ current.item.tried }}</span></div>
              <PendingBar :failure="failure"><RouterLink v-if="current.item.job" :to="`/jobs/${current.item.job}`">正在抓取</RouterLink><template v-else><ElButton type="primary" :disabled="busy" @click="refetch(current as Of<'missing'>)">重新抓取</ElButton><RouterLink to="/upload">上传原件</RouterLink></template></PendingBar>
            </template>
            <template v-else>
              <ElTable :data="current.item.families" row-key="familyId" class="data-table">
                <ElTableColumn label="专利家族" min-width="260"><template #default="{ row }: { row: Label['families'][number] }"><RouterLink :to="`/family/${encodeURIComponent(row.familyId)}`">{{ row.title }}</RouterLink></template></ElTableColumn>
                <ElTableColumn label="部位" min-width="200"><template #default="{ row }: { row: Label['families'][number] }">{{ row.slots.join('、') }}</template></ElTableColumn>
                <ElTableColumn v-if="current.item.families.some((f) => f.reason)" label="没有标成的原因" min-width="300" prop="reason" />
              </ElTable>
              <PendingBar v-if="!current.item.job" :failure="failure"><ElButton type="primary" :disabled="busy" @click="label(current as Of<'labels'>)">全部补标 {{ current.item.families.length }}</ElButton></PendingBar>
            </template>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.split { display: grid; grid-template-columns: 300px minmax(0, 1fr); align-items: start; gap: var(--spacing-section); }
.todo { position: sticky; top: 62px; max-height: calc(100vh - 82px); overflow-y: auto; }
.todo section { padding: 14px 12px 12px; }
.todo section + section { border-top: 1px solid var(--color-border); }
.todo h2 { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 4px 6px; color: var(--color-text-heading); font-size: var(--font-size-title); font-weight: 600; }
.todo h2 span { color: var(--color-text-secondary); font-size: var(--font-size-badge); font-weight: 400; }
.rows { margin-left: 6px; padding-left: 8px; border-left: 2px solid var(--color-border); }
.pick { display: block; width: 100%; padding: 7px 10px; border: 0; border-radius: var(--radius-tag); color: var(--color-text-secondary); background: none; cursor: pointer; font-size: var(--font-size-caption); line-height: 1.5; overflow-wrap: anywhere; text-align: left; }
.pick:hover { background: var(--color-bg-subtle); }
.pick[aria-current="true"] { color: var(--color-primary); background: var(--color-primary-light); font-weight: 500; }
.pick:focus-visible { outline-offset: -2px; }
.detail { display: grid; min-width: 0; gap: 14px; scroll-margin-top: 62px; }
.detail section > .panel-item { border-top: 1px solid var(--color-border); }
@media (max-width: 820px) {
  .split { grid-template-columns: minmax(0, 1fr); }
  .todo { position: static; max-height: none; }
}
</style>
