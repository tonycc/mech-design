<script setup lang="ts">
import { ElMessageBox } from 'element-plus';
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import ClaimKind from '../components/ClaimKind.vue';
import CustomerCheckDialog, { type Target } from '../components/CustomerCheckDialog.vue';
import FamilySummary from '../components/FamilySummary.vue';
import HistoryLink from '../components/HistoryLink.vue';
import OriginalFile from '../components/OriginalFile.vue';
import KnowledgeItem from '../components/KnowledgeItem.vue';
import NotFetched from '../components/NotFetched.vue';
import LightTag from '../components/LightTag.vue';
import PageState from '../components/PageState.vue';
import PatentReview from '../components/PatentReview.vue';
import ReportError from '../components/ReportError.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { CHECK_RESULT, CLAIM_KIND, countryName, currentWording, LIGHT_NAME, RIGHT_TYPE } from '../lib/labels.ts';
import { can } from '../lib/session.ts';
import { canReview } from '../lib/review.ts';
import { pageTitle } from '../lib/state.ts';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
const { data, error, loading, reload } = useApi<Api['patent']>(() => (id.value ? { path: `patents/${encodeURIComponent(id.value)}` } : null));
watch([data, () => route.path], () => { if (data.value) pageTitle.value = data.value.patent.title; }, { flush: 'post' });

/** 看的是网页时，为什么不是 PDF */
const NO_PDF = { absent: '数据源没有这件专利的 PDF，下面是保存的网页', failed: 'PDF 没有取到，下面是保存的网页', waiting: '还没有另存 PDF，下面是保存的网页' } as const;
/** 没有取到原文的，没有可看的两页 */
const got = computed(() => data.value?.patent.parseState !== 'not_fetched');
const tab = computed(() => (route.params.claim ? 'claims' : 'original'));
/** 换一件或换页签时，仍记着是从哪个任务打开的 */
const to = (docId: string, claims: boolean) => ({ path: `/patent/${encodeURIComponent(docId)}${claims ? '/claims' : ''}`, query: route.query });

type Claim = Api['patent']['claims'][number];
/** 独立权利要求一句一行；其余整条一行 */
const partsOf = (c: Claim) => (c.elements?.length ? c.elements.map((e) => ({ key: e.id, text: e.quote, element: e })) : [{ key: 'text', text: c.text, element: null }]);
/** 没有拆解的原因 */
const noSplit = computed(() => {
  const { patentRightType, parseState, splitProblem } = data.value!.patent;
  if (patentRightType === 'design') return '外观设计保护的是外形，不拆解技术特征';
  if (splitProblem) return `没有拆解成功：${currentWording(splitProblem)}`;
  return parseState === 'elements_done' ? '没有拆解' : '还没有拆解';
});

// 链接写明第几条的，滚动到那一条
watch([data, () => route.params.claim], async () => {
  if (!data.value || !Number(route.params.claim)) return;
  await nextTick();
  document.getElementById(`claim-${String(route.params.claim)}`)?.scrollIntoView({ block: 'start' });
}, { flush: 'post' });

type Right = Api['patent']['rights'][number];
type Check = Right['customers'][number];
type Group = Right & { rights: Right[]; countries: string[] };
const checkKey = (c: Check) => [c.statusLight, c.registerName, c.queryRef, c.checkedBy, c.checkedOn, c.note];
/** 灯号、原因、到期日、备注和两方的查册结论都相同的国家合成一行 */
const groups = computed(() => {
  const map = new Map<string, Group>();
  for (const r of data.value?.rights ?? []) {
    const key = JSON.stringify([r.light, r.reason, r.estExpiry, r.note, r.checkedBy, r.checkedOn, r.registerName, r.queryRef, r.product, r.customers.map(checkKey), r.shared.map(checkKey)]);
    const group = map.get(key);
    if (group) {
      group.rights.push(r);
      group.countries.push(r.country);
    } else map.set(key, { ...r, rights: [r], countries: [r.country] });
  }
  return [...map.values()];
});
/** 除了灯号还有内容要写的 */
const told = computed(() => groups.value.filter((g) => g.estExpiry || g.note || g.checkedBy || g.customers.length || g.shared.length || g.conflict || g.outdated || g.light === 'WHITE'));
/** 有上一次的拆解结果，但现在不能用来比对 */
const outdated = computed(() => data.value?.patent.parseState !== 'elements_done' && Boolean(data.value?.claims.some((c) => c.elements?.length)));
/** 合成一行的各国，第 i 条查册内容都相同 */
const targets = (g: Group, i: number): Target[] => g.rights.map((r) => ({ country: r.country, check: r.customers[i] ?? null }));

/** 正在登记或修改的查册；登记的没有 check */
const editing = ref<Target[] | null>(null);
const failure = ref('');
const closed = () => {
  editing.value = null;
  void reload();
};
async function revoke(g: Group, i: number) {
  failure.value = '';
  const names = g.countries.map(countryName).join('、');
  try {
    await ElMessageBox.confirm(`撤销后 ${names} 按${g.customers.length + g.shared.length > 1 ? '其余的查册和' : ''}知识库的结论显示灯号`, '撤销本公司查册', { confirmButtonText: '撤销', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' });
  } catch {
    return;
  }
  try {
    for (const { country, check } of targets(g, i)) await saveApi('DELETE', `customer-checks/${encodeURIComponent(check!.docId)}/${encodeURIComponent(country)}`, { updatedAt: check!.updatedAt });
  } catch (e) {
    failure.value = (e as Error).message;
  }
  await reload();
}
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
      <div class="status-tabs">
        <RouterLink v-for="m in data.members" :key="m.docId" class="status-tab" :class="{ active: m.docId === data.patent.docId }" replace :to="to(m.docId, tab === 'claims')">
          <span v-if="m.light" class="dot" :class="`dot--${m.light}`" />{{ countryName(m.country) }} <span class="mono">{{ m.effectivePublication }}</span>
        </RouterLink>
      </div>
      <div class="tab-bar">
        <div class="status-tabs">
          <template v-if="got">
            <RouterLink class="status-tab" :class="{ active: tab === 'original' }" replace :to="to(data.patent.docId, false)">原文</RouterLink>
            <RouterLink class="status-tab" :class="{ active: tab === 'claims' }" replace :to="to(data.patent.docId, true)">权利要求</RouterLink>
          </template>
        </div>
        <div class="tab-end">
          <span v-for="g in groups" :key="g.countries.join()" class="lit">
            <LightTag :light="g.light" :reason="g.reason" />
            <details v-if="g.countries.length > 6" class="more"><summary>{{ g.countries.length }} 国</summary><div>{{ g.countries.map(countryName).join('、') }}</div></details>
            <span v-else-if="g.countries.length > 1 || g.countries[0] !== data.patent.country">{{ g.countries.map(countryName).join('、') }}</span>
            <button v-if="can('check') && !g.customers.length" class="text-link" :aria-label="`登记 ${g.countries.map(countryName).join('、')} 的本公司查册`" @click="editing = targets(g, 0)">登记本公司查册</button>
          </span>
          <span>{{ RIGHT_TYPE[data.patent.patentRightType] }}</span><span>{{ data.patent.assigneeOrAuthor }}</span>
          <a :href="data.patent.sourceUrl" target="_blank" rel="noopener noreferrer">查看来源</a>
        </div>
      </div>
      <section class="content-panel content-panel--flush">
        <FamilySummary :summary="data.summary" :title="data.patent.title" />
        <div v-for="g in told" :key="g.countries.join()" class="panel-item facts">
          <p v-if="groups.length > 1" class="muted">{{ g.countries.length > 6 ? `${g.countries.length} 国` : g.countries.map(countryName).join('、') }}</p>
          <p v-if="g.estExpiry" class="tabular">预计 {{ g.estExpiry }} 到期</p>
          <p v-if="g.note">{{ g.note }}</p>
          <p v-if="(g.customers.length && g.checkedBy) || g.conflict || g.outdated">知识库{{ g.checkedBy ? '查册' : '结论' }}：{{ LIGHT_NAME[g.product.light] }} {{ g.product.reason }}<template v-if="g.checkedBy">　{{ g.registerName }} <span class="mono">{{ g.queryRef }}</span>　{{ g.checkedBy }} {{ g.checkedOn }}</template></p>
          <p v-else-if="g.checkedBy">官方查册：<template v-if="g.registerName">{{ g.registerName }} <span class="mono">{{ g.queryRef }}</span>　</template>{{ g.checkedBy }} {{ g.checkedOn }}</p>
          <template v-for="(c, i) in [...g.customers, ...g.shared]" :key="c.docId">
            <div class="line">
              <span>本公司查册：{{ CHECK_RESULT[c.statusLight] }}　{{ c.registerName }} <span class="mono">{{ c.queryRef }}</span>　{{ c.checkedBy }} {{ c.checkedOn }}</span>
              <template v-if="i >= g.customers.length"><RouterLink v-if="can('check')" to="/kb">对应到多件专利</RouterLink><span v-else>对应到多件专利</span></template>
              <span v-else-if="can('check')" class="check-actions">
                <button class="text-link" :aria-label="`修改 ${g.countries.map(countryName).join('、')} 的本公司查册 ${c.queryRef}`" @click="editing = targets(g, i)">修改</button>
                <button class="text-link" :aria-label="`撤销 ${g.countries.map(countryName).join('、')} 的本公司查册 ${c.queryRef}`" @click="revoke(g, i)">撤销</button>
              </span>
            </div>
            <p v-if="c.note" class="muted">{{ c.note }}</p>
          </template>
          <p v-if="g.light === 'WHITE'" class="muted">仅排除本件专利权利，仍须核对其他有效专利</p>
        </div>
        <div v-if="data.patent.scopeVsUs" class="panel-item">与美国版相比：{{ data.patent.scopeVsUs }}</div>
      </section>

      <NotFetched v-if="!got" :doc-id="data.patent.docId" :state="data.fetching" />
      <template v-else-if="tab === 'original'">
        <ElAlert v-if="!data.patent.descriptionComplete" type="warning" :closable="false" :title="data.patent.description ? '说明书没有取全，请看来源' : '说明书没有取到原文，请看来源'" />
        <ElAlert v-if="data.pdf" type="info" :closable="false" :title="NO_PDF[data.pdf]" />
        <OriginalFile v-if="data.original" :key="data.patent.docId" :path="`patents/${encodeURIComponent(data.patent.docId)}/original`" :format="data.original" :label="data.patent.effectivePublication" />
        <template v-else>
          <ElAlert type="warning" :closable="false"><template #title>没有保存这件专利的原件　<a :href="data.patent.sourceUrl" target="_blank" rel="noopener noreferrer">查看来源</a></template></ElAlert>
          <section v-if="data.patent.description" class="content-panel">
            <div class="original description" :lang="data.patent.textLanguage">{{ data.patent.description }}</div>
          </section>
        </template>
      </template>
      <section v-if="!got || tab === 'claims'" class="content-panel content-panel--flush">
        <div class="panel-header review">
          <StatusTag v-if="data.patent.sameModelReview" tone="warning">同模型复核</StatusTag>
          <ReportError :key="data.patent.docId" :target-id="data.patent.docId" :label="data.patent.effectivePublication" class="panel-end"><PatentReview :data="data" /><HistoryLink kind="patent" :record-id="data.patent.docId" :label="data.patent.effectivePublication" /></ReportError>
        </div>
        <template v-if="got">
          <div v-if="!data.claims.length" class="panel-item">这件专利的权利要求没有解析出来，请看来源。</div>
          <template v-else>
            <div v-if="outdated" class="panel-item warn">{{ data.patent.splitProblem ? `重新拆解没有通过，以下是原来的结果，不参与比对：${currentWording(data.patent.splitProblem)}` : '等待重新拆解，以下是原来的结果，不参与比对' }}</div>
            <div class="claims" role="table" aria-label="权利要求">
              <div class="heads" role="row"><span role="columnheader">权利要求</span><span role="columnheader">原文</span><span role="columnheader">必须具备的技术特征（模型整理）</span></div>
              <div v-for="c in data.claims" :id="`claim-${c.claimNo}`" :key="c.claimNo" class="claim" :class="{ asked: route.params.claim === String(c.claimNo) }" role="rowgroup">
                <div v-for="(x, i) in partsOf(c)" :key="x.key" class="part" role="row">
                  <div role="cell" class="no"><template v-if="!i"><span>{{ c.claimNo }}　{{ CLAIM_KIND[c.kind] }}</span><ClaimKind v-if="c.kindConfirmed" :data="data" :claim="c" /><span v-if="c.scopeDifferenceNote" class="muted">{{ c.scopeDifferenceNote }}</span></template></div>
                  <div role="cell" class="original" :lang="data.patent.textLanguage">{{ x.text }}</div>
                  <div role="cell">
                    <template v-if="x.element">{{ x.element.feature }}<ul v-if="x.element.species.length"><li v-for="t in x.element.species" :key="t">{{ t }}</li></ul><div><span v-for="t in x.element.terms" :key="t" class="term-tag">{{ t }}</span></div></template>
                    <span v-else-if="c.kind === 'independent' || c.kind === 'to_confirm'" class="muted">{{ c.kind === 'to_confirm' ? '类型还没有确认' : noSplit }}<template v-if="canReview && data.patent.patentRightType !== 'design'">　<RouterLink :to="{ path: '/review', query: { at: `${c.kind === 'to_confirm' ? 'kinds' : 'split'}-${data.patent.docId}` } }">去处理</RouterLink></template></span>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </template>
      </section>
      <section v-if="data.knowledge.length && (!got || tab === 'claims')" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">相关设计知识</h2></div>
        <KnowledgeItem v-for="k in data.knowledge" :key="k.recordId" :item="k" />
      </section>
    </template>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
    <CustomerCheckDialog v-if="editing && data" :doc-id="data.patent.docId" :publications="data.patent.publications" :targets="editing" @close="closed" />
  </div>
</template>

<style scoped>
.check-actions { display: inline-flex; gap: 12px; margin-left: auto; }
.line { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 4px 14px; }
.lit { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
details summary { cursor: pointer; }
.more { position: relative; }
.more > div { position: absolute; z-index: 5; top: 100%; right: 0; width: 280px; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: var(--radius-button); background: var(--color-bg-base); }
.facts { display: grid; gap: 4px; }
.review { align-items: flex-start; }
.warn { color: var(--color-warning-strong); background: var(--color-warning-light); }
.heads, .part { display: grid; grid-template-columns: 150px 1.2fr 1fr; gap: 18px; padding: 12px 16px; }
.heads { color: var(--color-text-secondary); background: var(--color-bg-page); font-size: var(--font-size-badge); font-weight: 600; }
.claim { border-top: 1px solid var(--color-border); scroll-margin-top: 60px; }
.claim.asked { background: var(--color-primary-light); }
.part + .part { padding-top: 0; }
.part > div { min-width: 0; }
.no { display: flex; flex-wrap: wrap; align-content: flex-start; align-items: center; gap: 4px 10px; }
.description { max-width: 85ch; white-space: pre-wrap; }
@media (max-width: 820px) {
  .heads { display: none; }
  .part { grid-template-columns: 1fr; gap: 6px; }
  .more > div { right: auto; left: 0; }
}
</style>
