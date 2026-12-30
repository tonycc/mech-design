<script setup lang="ts">
import type { ConfirmedKind } from '@mech-design/shared';
import { ElMessage } from 'element-plus';
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ConclusionDialog from '../components/ConclusionDialog.vue';
import JobTable from '../components/JobTable.vue';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { kindsOn, usePolling } from '../lib/jobs.ts';
import { CLAIM_KIND, countryName, currentWording, REVIEW_ACTION } from '../lib/labels.ts';
import { usePages, useWantedPage } from '../lib/pages.ts';
import { useAction } from '../lib/review.ts';

type Review = Api['review'];
type Version = NonNullable<Review['conclusions'][number]['draft']['versions']>['others'][number];
type Missing = Review['missing'][number];
type Split = Review['split'][number];
type Label = Review['labels'][number];
type Handled = Api['handled']['rows'][number];
const KINDS: ConfirmedKind[] = ['independent', 'dependent', 'cross_reference', 'deleted'];

const route = useRoute();
const router = useRouter();
const tab = computed(() => String(route.params.tab ?? ''));
const { data, error, loading, reload } = useApi<Review>(() => ({ path: 'review' }));
usePolling(() => Boolean(data.value?.missing.some((m) => m.job) || data.value?.labels.some((l) => l.job)), () => loading.value, reload);
const { wanted, show } = useWantedPage();
const { data: handled, error: unread, loading: reading, reload: readHandled } = useApi<Api['handled']>(() => (tab.value === 'handled' ? { path: 'review/handled', query: { page: wanted.value } } : null));
const { busy, failure, act } = useAction();
const total = computed(() => (data.value ? data.value.missing.length + data.value.kinds.length + data.value.split.length + data.value.slots.length + data.value.conclusions.length + data.value.labels.reduce((n, l) => n + l.families.length, 0) : 0));

/** 各类连着排，合起来分页；at 是待办里用的编号。没有打开“待处理”时不分页，免得改动别的页签的页码 */
const pending = computed(() => (tab.value || !data.value ? [] : [
  ...data.value.kinds.map((k) => ({ type: 'kinds' as const, at: `kinds-${k.docId}`, item: k })),
  ...data.value.slots.map((u) => ({ type: 'slots' as const, at: `slots-${u.familyId}`, item: u })),
  ...data.value.conclusions.map((c) => ({ type: 'conclusions' as const, at: `conclusion-${c.id}`, item: c })),
  ...data.value.split.map((p) => ({ type: 'split' as const, at: `split-${p.docId}`, item: p })),
  ...data.value.missing.map((m) => ({ type: 'missing' as const, at: `missing-${m.docId}`, item: m })),
  ...data.value.labels.flatMap((l) => l.families.map((family) => ({ type: 'labels' as const, at: `label-${l.domain}-${family.familyId}`, item: { label: l, family } }))),
]));
type Pending = (typeof pending.value)[number];
const paged = usePages(() => pending.value, { at: (p) => p.at === route.query.at });
const shown = computed(() => {
  const of = <T extends Pending['type']>(type: T) => paged.rows.filter((p): p is Extract<Pending, { type: T }> => p.type === type).map((p) => p.item as Extract<Pending, { type: T }>['item']);
  const families = of('labels');
  return {
    kinds: of('kinds'), slots: of('slots'), conclusions: of('conclusions'), split: of('split'), missing: of('missing'),
    labels: [...new Set(families.map((f) => f.label))].map((l) => ({ ...l, all: l.families.length, families: families.filter((f) => f.label === l).map((f) => f.family) })),
  };
});

/** 表格要过几帧才画出各行，等页面高度连着几帧不变；最多等 30 帧 */
async function settled() {
  let height = -1;
  for (let frames = 0, same = 0; frames < 30 && same < 3; frames++) {
    await new Promise(requestAnimationFrame);
    const now = document.documentElement.scrollHeight;
    same = now === height ? same + 1 : 0;
    height = now;
  }
}
// 从待办点进来的，滚动到那一条
let sought = false;
watch(data, async () => {
  if (sought || !data.value || !route.query.at) return;
  sought = true;
  await nextTick();
  await settled();
  document.getElementById(String(route.query.at))?.scrollIntoView({ block: 'center' });
});

const patentPath = (docId: string) => `patents/${encodeURIComponent(docId)}`;
const link = (docId: string) => `/patent/${encodeURIComponent(docId)}`;

/** 选好还没保存的类型和部位；键里带校验值，内容变了就不沿用 */
const kinds = reactive<Record<string, ConfirmedKind>>({});
const kindKey = (k: Review['kinds'][number], claimNo: number) => `${k.docId} ${k.version} ${claimNo}`;
const chosenKinds = (k: Review['kinds'][number]) => k.claims.flatMap(({ claimNo }) => (kinds[kindKey(k, claimNo)] ? [{ claimNo, kind: kinds[kindKey(k, claimNo)]! }] : []));
const slots = reactive<Record<string, string[]>>({});
const toggle = (familyId: string, slot: string) => {
  const now = slots[familyId] ?? [];
  slots[familyId] = now.includes(slot) ? now.filter((s) => s !== slot) : [...now, slot];
};

async function run(work: () => Promise<unknown>, said?: string, confirm?: Parameters<typeof act>[1]) {
  if (await act(work, confirm) && said) ElMessage.success(said);
  await reload();
}
const QUEUED = '已排队，可在“处理任务”里查看';
const refetch = (m: Missing) => run(() => saveApi('POST', `${patentPath(m.docId)}/refetch`, {}));
const split = (p: Split) => run(() => saveApi('POST', `${patentPath(p.docId)}/split`, { version: p.version }), QUEUED);
const confirmKinds = (k: Review['kinds'][number]) => run(() => saveApi('PUT', `${patentPath(k.docId)}/claim-kinds`, { version: k.version, kinds: chosenKinds(k) }), '已保存');
async function place(familyId: string) {
  let jobId = 0;
  if (await act(async () => { ({ jobId } = await saveApi<Api['familyPlaced']>('PUT', `unplaced/${encodeURIComponent(familyId)}/slots`, { slots: slots[familyId] ?? [] })); })) await router.push(`/jobs/${jobId}`);
  else await reload();
}
async function label(domain: string) {
  let jobId = 0;
  if (await act(async () => { ({ jobId } = await saveApi<Api['domainLabelled']>('POST', `domains/${encodeURIComponent(domain)}/label`, {})); })) await router.push(`/jobs/${jobId}`);
  else await reload();
}
/** 来源变了的，不改就是保持原来那一条 */
const keeps = (c: Review['conclusions'][number]) => (c.draft.replaces ? '保持原样' : '不收录');
const drop = (c: Review['conclusions'][number]) => run(() => saveApi('POST', `conclusions/${c.id}/drop`, { version: c.version }), undefined, { title: keeps(c), message: c.title, button: keeps(c) });
const editing = ref<Review['conclusions'][number] | null>(null);
const closed = () => {
  editing.value = null;
  failure.value = '';
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink class="status-tab" :class="{ active: !tab }" to="/review">待处理{{ total ? ` ${total}` : '' }}</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'jobs' }" to="/review/jobs">处理任务</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'handled' }" to="/review/handled">处理记录</RouterLink>
    </div>
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" class="failure" @close="failure = ''" />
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
      <PageState v-if="!total" empty="没有待处理的内容" />
      <section v-for="k in shown.kinds" :id="`kinds-${k.docId}`" :key="k.docId" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ countryName(k.country) }} <RouterLink class="mono" :to="link(k.docId)">{{ k.publication }}</RouterLink></h2><span class="muted">{{ k.title }}</span><StatusTag tone="warning">权利要求类型待确认</StatusTag></div>
        <div v-for="c in k.claims" :key="c.claimNo" class="panel-item">
          <div class="original" :lang="k.textLanguage">{{ c.claimNo }}　{{ c.text }}</div>
          <ElRadioGroup v-model="kinds[kindKey(k, c.claimNo)]" :aria-label="`权利要求 ${c.claimNo} 的类型`"><ElRadio v-for="x in KINDS" :key="x" :value="x">{{ CLAIM_KIND[x] }}</ElRadio></ElRadioGroup>
        </div>
        <div class="panel-item"><ElButton type="primary" :disabled="busy || !chosenKinds(k).length" @click="confirmKinds(k)">保存</ElButton></div>
      </section>
      <section v-for="u in shown.slots" :id="`slots-${u.familyId}`" :key="u.familyId" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title"><a class="mono" :href="`https://patents.google.com/patent/${encodeURIComponent(u.request)}`" target="_blank" rel="noopener noreferrer">{{ u.request }}</a></h2><span class="muted">{{ u.title }}</span><StatusTag tone="warning">{{ u.reason }}</StatusTag></div>
        <div v-if="u.claim" class="panel-item original" :lang="u.claim.language">{{ u.claim.text }}</div>
        <div class="panel-item chips" role="group" aria-label="部位"><button v-for="s in u.slots" :key="s.id" class="chip" :aria-pressed="Boolean(slots[u.familyId]?.includes(s.id))" @click="toggle(u.familyId, s.id)">{{ s.name }}</button></div>
        <div class="panel-item"><ElButton type="primary" :disabled="busy || !slots[u.familyId]?.length" @click="place(u.familyId)">保存</ElButton></div>
      </section>
      <section v-for="c in shown.conclusions" :id="`conclusion-${c.id}`" :key="c.id" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ c.title }}</h2><RouterLink v-if="c.draft.replaces" :to="{ path: '/knowledge', query: { at: c.draft.replaces } }" class="mono">{{ c.draft.replaces }}</RouterLink><StatusTag tone="warning" class="reason">{{ currentWording(c.reason) }}</StatusTag></div>
        <div class="pair" :class="{ single: !c.draft.quote }">
          <div v-if="c.draft.quote"><p class="muted">{{ c.draft.quote.where }}</p><div class="original" :lang="c.draft.quote.language">{{ c.draft.quote.text }}</div></div>
          <div><b v-if="c.draft.record.value !== undefined" class="tabular">{{ c.draft.record.value }} {{ c.draft.record.unit }}</b><p v-if="c.draft.record.literal_check">{{ currentWording(c.draft.record.literal_check) }}</p><p class="muted">{{ c.draft.record.conditions }}</p><p class="mono">{{ c.draft.record.sources?.join('、') }}</p></div>
        </div>
        <ElTable v-if="c.draft.versions" :data="c.draft.versions.others" row-key="source" class="data-table">
          <ElTableColumn label="国家" width="90"><template #default="{ row }: { row: Version }">{{ countryName(row.country) }}</template></ElTableColumn>
          <ElTableColumn label="原文" min-width="320"><template #default="{ row }: { row: Version }"><span v-if="row.quotes" :lang="row.language" class="quotes">{{ row.quotes.join('\n……\n') }}</span><span v-else class="muted">没有写到</span></template></ElTableColumn>
          <ElTableColumn label="不同之处" min-width="260"><template #default="{ row }: { row: Version }">{{ currentWording(row.problem ?? '') }}</template></ElTableColumn>
        </ElTable>
        <div class="panel-item"><ElButton type="primary" :disabled="busy" @click="editing = c">修改</ElButton><ElButton :disabled="busy" @click="drop(c)">{{ keeps(c) }}</ElButton></div>
      </section>
      <section v-if="shown.split.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">未拆解</h2></div>
        <ElTable :data="shown.split" row-key="docId" class="data-table">
          <ElTableColumn label="专利" min-width="230"><template #default="{ row }: { row: Split }"><div :id="`split-${row.docId}`" class="stack-cell"><span>{{ countryName(row.country) }} <RouterLink class="mono" :to="link(row.docId)">{{ row.publication }}</RouterLink></span><span>{{ row.title }}</span></div></template></ElTableColumn>
          <ElTableColumn label="原因" min-width="360"><template #default="{ row }: { row: Split }">{{ currentWording(row.splitProblem ?? '还没有拆解') }}</template></ElTableColumn>
          <ElTableColumn label="操作" width="110" fixed="right"><template #default="{ row }: { row: Split }"><button class="text-link" :disabled="busy" :aria-label="`重新拆解 ${row.publication}`" @click="split(row)">重新拆解</button></template></ElTableColumn>
        </ElTable>
      </section>
      <section v-if="shown.missing.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">未取全</h2></div>
        <ElTable :data="shown.missing" row-key="docId" class="data-table">
          <ElTableColumn label="专利" min-width="230"><template #default="{ row }: { row: Missing }"><div :id="`missing-${row.docId}`" class="stack-cell"><span>{{ countryName(row.country) }} <RouterLink class="mono" :to="link(row.docId)">{{ row.publication }}</RouterLink></span><span>{{ row.title }}</span></div></template></ElTableColumn>
          <ElTableColumn label="原因" min-width="300"><template #default="{ row }: { row: Missing }"><div class="stack-cell"><span>{{ row.reason }}</span><span v-if="row.tried && row.tried !== row.reason" class="muted">{{ row.tried }}</span></div></template></ElTableColumn>
          <ElTableColumn label="操作" width="180" fixed="right">
            <template #default="{ row }: { row: Missing }"><div class="row-actions"><RouterLink v-if="row.job" :to="`/jobs/${row.job}`">正在抓取</RouterLink><template v-else><button class="text-link" :disabled="busy" :aria-label="`重新抓取 ${row.awaiting}`" @click="refetch(row)">重新抓取</button><RouterLink to="/upload">上传原件</RouterLink></template></div></template>
          </ElTableColumn>
        </ElTable>
      </section>
      <section v-for="l in shown.labels" :key="l.domain" class="content-panel content-panel--flush">
        <div :id="`labels-${l.domain}`" class="panel-header"><h2 class="panel-title">{{ l.name }}　待补标部位 {{ l.all }}</h2><RouterLink v-if="l.job" :to="`/jobs/${l.job}`" class="end">正在补标</RouterLink><ElButton v-else type="primary" class="end" :disabled="busy" @click="label(l.domain)">全部补标</ElButton></div>
        <ElTable :data="l.families" row-key="familyId" class="data-table">
          <ElTableColumn label="专利家族" min-width="260"><template #default="{ row }: { row: Label['families'][number] }"><RouterLink :id="`label-${l.domain}-${row.familyId}`" :to="`/family/${encodeURIComponent(row.familyId)}`">{{ row.title }}</RouterLink></template></ElTableColumn>
          <ElTableColumn label="部位" min-width="200"><template #default="{ row }: { row: Label['families'][number] }">{{ row.slots.join('、') }}</template></ElTableColumn>
          <ElTableColumn v-if="l.families.some((f) => f.reason)" label="没有标成的原因" min-width="300" prop="reason" />
        </ElTable>
      </section>
      <ListPages :pages="paged" />
    </template>
    <ConclusionDialog v-if="editing" :item="editing" @close="closed" />
  </div>
</template>

<style scoped>
.failure { white-space: pre-line; }
.end { margin-left: auto; }
.row-actions { display: flex; gap: 14px; }
.pair { display: grid; grid-template-columns: 1fr 1fr; }
.pair.single { grid-template-columns: 1fr; }
.pair > div { padding: 14px 16px; }
.pair > div + div { border-left: 1px solid var(--color-border); }
.pair + .panel-item { border-top: 1px solid var(--color-border); }
.reason { white-space: normal; }
.quotes { white-space: pre-line; }
@media (max-width: 820px) {
  .pair { grid-template-columns: 1fr; }
  .pair > div + div { border-left: 0; }
}
</style>
