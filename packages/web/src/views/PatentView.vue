<script setup lang="ts">
import { isReviewed } from '@mech-design/shared/review-state';
import { ElMessageBox } from 'element-plus';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import ClaimKind from '../components/ClaimKind.vue';
import CustomerCheckDialog, { type Target } from '../components/CustomerCheckDialog.vue';
import HistoryLink from '../components/HistoryLink.vue';
import KnowledgeItem from '../components/KnowledgeItem.vue';
import LightTag from '../components/LightTag.vue';
import PageState from '../components/PageState.vue';
import PatentReview from '../components/PatentReview.vue';
import ReportError from '../components/ReportError.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { CHECK_RESULT, CLAIM_KIND, countryName, LIGHT_NAME, RIGHT_TYPE } from '../lib/labels.ts';
import { can } from '../lib/session.ts';
import { pageTitle } from '../lib/state.ts';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
const { data, error, loading, reload } = useApi<Api['patent']>(() => (id.value ? { path: `patents/${encodeURIComponent(id.value)}` } : null));
watch([data, () => route.path], () => { if (data.value) pageTitle.value = data.value.patent.title; }, { flush: 'post' });

const asked = computed(() => Number(route.params.claim) || null);
const split = computed(() => data.value?.claims.filter((c) => c.elements?.length) ?? []);
const claim = computed(() => split.value.find((c) => c.claimNo === asked.value) ?? split.value[0]);
/** 链接指向没有拆解的权利要求时，展开原文 */
const others = computed(() => data.value?.claims.filter((c) => !c.elements?.length) ?? []);
const openOthers = computed(() => !claim.value || others.value.some((c) => c.claimNo === asked.value));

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
      <div class="line"><span class="muted">{{ data.patent.assigneeOrAuthor }}</span><span v-if="isReviewed(data.patent)" class="muted">{{ data.patent.reviewedBy }} 已核对 {{ data.patent.reviewedOn }}</span><StatusTag v-else tone="warning">未经人工核对</StatusTag></div>
      <ReportError :key="data.patent.docId" :target-id="data.patent.docId" :label="data.patent.effectivePublication"><PatentReview :data="data" /><HistoryLink kind="patent" :record-id="data.patent.docId" :label="data.patent.effectivePublication" /></ReportError>
      <div class="status-tabs">
        <RouterLink v-for="m in data.members" :key="m.docId" class="status-tab" :class="{ active: m.docId === data.patent.docId }" replace :to="`/patent/${encodeURIComponent(m.docId)}`">
          <span v-if="m.light" class="dot" :class="`dot--${m.light}`" />{{ countryName(m.country) }} <span class="mono">{{ m.effectivePublication }}</span>
        </RouterLink>
      </div>
      <section class="content-panel content-panel--flush">
        <div v-for="g in groups" :key="g.countries.join()" class="panel-item">
          <div class="line">
            <LightTag :light="g.light" :reason="g.reason" />
            <details v-if="g.countries.length > 6"><summary>{{ g.countries.length }} 个国家</summary>{{ g.countries.map(countryName).join('、') }}</details>
            <span v-else>{{ g.countries.map(countryName).join('、') }}</span>
            <span v-if="g.estExpiry" class="muted tabular">预计 {{ g.estExpiry }} 到期</span>
            <button v-if="can('check') && !g.customers.length" class="text-link check-actions" :aria-label="`登记 ${g.countries.map(countryName).join('、')} 的本公司查册`" @click="editing = targets(g, 0)">登记本公司查册</button>
          </div>
          <p v-if="g.note" class="muted">{{ g.note }}</p>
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
          <p v-if="g.light === 'WHITE'" class="muted">仅排除本件专利权利，仍须核对同部位其他有效专利</p>
        </div>
        <div class="panel-item line"><span>{{ RIGHT_TYPE[data.patent.patentRightType] }}</span><a :href="data.patent.sourceUrl" target="_blank" rel="noopener noreferrer">查看来源</a></div>
        <div v-if="data.patent.scopeVsUs" class="panel-item">与美国版相比：{{ data.patent.scopeVsUs }}</div>
      </section>

      <template v-if="claim">
        <ElAlert v-if="data.patent.parseState !== 'elements_done'" type="warning" :closable="false" :title="data.patent.splitProblem ? '重新拆解没有通过，以下是原来的结果，不参与比对' : '等待重新拆解，以下是原来的结果，不参与比对'" :description="data.patent.splitProblem ?? undefined" />
        <div v-if="split.length > 1" class="status-tabs">
          <RouterLink v-for="c in split" :key="c.claimNo" class="status-tab" :class="{ active: c === claim }" replace :to="`/patent/${encodeURIComponent(id)}/${c.claimNo}`">权利要求 {{ c.claimNo }}</RouterLink>
        </div>
        <section class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">权利要求 {{ claim.claimNo }}</h2><ClaimKind v-if="claim.kindConfirmed" :key="claim.claimNo" :data="data" :claim="claim" /><StatusTag v-if="data.patent.sameModelReview" tone="warning">同模型复核</StatusTag><span v-if="claim.scopeDifferenceNote" class="muted">{{ claim.scopeDifferenceNote }}</span></div>
          <div v-for="e in claim.elements" :key="e.id" class="pair">
            <div class="original" :lang="data.patent.textLanguage">{{ e.quote }}</div>
            <div>{{ e.feature }}<ul v-if="e.species.length"><li v-for="s in e.species" :key="s">{{ s }}</li></ul><div><span v-for="t in e.terms" :key="t" class="term-tag">{{ t }}</span></div></div>
          </div>
        </section>
      </template>
      <ElAlert v-else-if="data.patent.parseState === 'not_fetched'" type="warning" :closable="false" title="这件专利没有取到原文，不能判断是否落入，请看来源。" />
      <ElAlert v-else-if="!data.claims.length" type="warning" :closable="false" title="这件专利的权利要求没有解析出来，请看来源。" />
      <ElAlert v-else type="warning" :closable="false" title="这件专利还没有拆解要件，请直接看原文。"><template v-if="data.patent.splitProblem" #default>{{ data.patent.splitProblem }}</template></ElAlert>

      <details v-if="others.length" :key="`${id}-${asked}`" class="content-panel content-panel--flush fold" :open="openOthers">
        <summary>{{ claim ? '其他权利要求' : '权利要求原文' }}</summary>
        <div v-for="c in others" :key="c.claimNo" class="claim"><div class="kind"><span>{{ c.claimNo }}　{{ CLAIM_KIND[c.kind] }}</span><ClaimKind v-if="c.kindConfirmed" :data="data" :claim="c" /></div><span class="original" :lang="data.patent.textLanguage">{{ c.text }}</span></div>
      </details>
      <details v-if="data.patent.description" :key="id" class="content-panel content-panel--flush fold">
        <summary>说明书原文{{ data.patent.descriptionComplete ? '' : '（不全）' }}</summary>
        <div class="original description" :lang="data.patent.textLanguage">{{ data.patent.description }}</div>
      </details>
      <ElAlert v-else-if="!data.patent.descriptionComplete" type="warning" :closable="false" title="说明书没有取到原文，请看来源。" />
      <section v-if="data.knowledge.length" class="content-panel content-panel--flush">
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
details summary { cursor: pointer; }
.pair { display: grid; grid-template-columns: 1fr 1fr; border-top: 1px solid var(--color-border); }
.pair > div { padding: 14px 16px; }
.pair > div + div { border-left: 1px solid var(--color-border); }
.claim { display: grid; grid-template-columns: 130px 1fr; gap: 16px; padding: 12px 16px; border-top: 1px solid var(--color-border); }
.kind { display: flex; flex-wrap: wrap; align-content: flex-start; align-items: center; gap: 4px 10px; }
.description { max-width: 85ch; padding: 0 16px 16px; white-space: pre-wrap; }
@media (max-width: 820px) {
  .pair, .claim { grid-template-columns: 1fr; }
  .pair > div + div { padding-top: 0; border-left: 0; }
}
</style>
