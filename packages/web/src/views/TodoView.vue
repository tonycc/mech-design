<script setup lang="ts">
import { MODEL_STEP_NAME } from '@mech-design/shared/model';
import { computed } from 'vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { BACKGROUND, CHANGE_KIND, countryName, JOB_KIND, jobName } from '../lib/labels.ts';
import { catalog, domainName, domains, slotName } from '../lib/state.ts';

interface Item { key: string; kind: string; what: string; why: string; to?: string; action?: string }
const { data, error, loading, reload } = useApi<Api['todo']>(() => ({ path: 'todo' }));
const now = new Date();
const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
const groups = computed(() => {
  if (!data.value) return [];
  const { background, jobs, review, terms, statuses, rechecks, coverage, reports, changes, models } = data.value;
  const missing: Item[] = [
    ...(models.none ? [{ key: 'models', kind: '待配置', what: '大模型', why: '', to: '/models', action: '配置' }] : []),
    ...(models.steps.length && !models.none ? [{ key: 'model-steps', kind: '待配置', what: '各步骤的模型', why: models.steps.map((s) => MODEL_STEP_NAME[s]).join('、'), to: '/models', action: '配置' }] : []),
    ...(catalog.value && !domains.value.length ? [{ key: 'first-domain', kind: '待配置', what: '第一个品类', why: '', to: '/domains', action: '新增' }] : []),
    ...background.filter((b) => b.kind === 'backup_disk').map((b): Item => ({ key: b.kind, kind: '待配置', what: BACKGROUND[b.kind], why: b.message })),
  ];
  return [
    ...(missing.length ? [{ name: '待配置', tone: 'warning' as const, items: missing }] : []),
    { name: '后台出错', tone: 'danger' as const, items: background.filter((b) => b.kind !== 'backup_disk').map((b): Item => ({ key: `background-${b.kind}`, kind: '后台出错', what: BACKGROUND[b.kind], why: b.message })) },
    { name: '失败的任务', tone: 'danger' as const, items: jobs.map((j): Item => ({ key: `job-${j.id}`, kind: '失败的任务', what: `${JOB_KIND[j.kind]} ${jobName(j)}`, why: j.problem ?? '', to: `/jobs/${j.id}` })) },
    { name: '待处理', tone: 'warning' as const, items: review.map((r): Item => ({ key: r.key, kind: '待处理', what: `${r.country ? `${countryName(r.country)} ` : ''}${r.name}`, why: r.reason, to: `/review?at=${encodeURIComponent(r.key)}`, action: '处理' })) },
    { name: '候选用语', tone: 'warning' as const, count: terms.reduce((n, t) => n + t.names.length, 0), items: terms.map((t): Item => ({ key: `terms-${t.domain}`, kind: '候选用语', what: `${domainName(t.domain)} ${t.names.length} 个`, why: t.names.join('、'), to: '/terms', action: '处理' })) },
    { name: '待查册', tone: 'warning' as const, items: [
      ...rechecks.map((s): Item => ({ key: `recheck-${s.docId}`, kind: '待查册', what: `${countryName(s.country)} ${s.publication} ${s.title}`, why: `已经授权，授权以前在${s.countries.map(countryName).join('、')}的查册不再有效`, to: `/register?at=${encodeURIComponent(s.docId)}`, action: '查册' })),
      ...statuses.map((s): Item => ({ key: `status-${s.docId}`, kind: '待查册', what: `${countryName(s.country)} ${s.publication} ${s.title}`, why: `公开源由 ${s.from} 变为 ${s.to}（${s.changedOn}）`, to: `/register?at=${encodeURIComponent(s.docId)}`, action: '查册' })),
    ] },
    { name: '报错', tone: 'warning' as const, items: reports.map((r): Item => ({ key: `report-${r.id}`, kind: '报错', what: r.description, why: `${r.targetId}　${r.reportedBy} ${r.reportedOn}`, to: '/reports' })) },
    { name: '需重新检索', tone: 'warning' as const, items: coverage.map((c): Item => ({ key: `coverage-${c.domain}-${c.country}-${c.slot}`, kind: '需重新检索', what: `${domainName(c.domain)} ${slotName(c.domain, c.slot)} ${countryName(c.country)}`, why: c.validUntil < today ? `采集记录已于 ${c.validUntil} 过期` : `采集记录有效期至 ${c.validUntil}`, to: '/coverage' })) },
    { name: '待发布', tone: 'info' as const, count: changes.length, items: changes.length ? [{ key: 'changes', kind: '待发布', what: `待发布的改动 ${changes.length} 项`, why: changes.map((c) => `${CHANGE_KIND[c.kind]}：${c.title}`).join('\n'), to: '/publish' } as Item] : [] },
  ];
});
const items = computed(() => groups.value.flatMap((g) => g.items.map((i) => ({ ...i, tone: g.tone }))));
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <section class="content-panel overview-strip"><span v-for="g in groups" :key="g.name">{{ g.name }} <b class="tabular" :class="g.items.length ? g.tone : ''">{{ 'count' in g ? g.count : g.items.length }}</b></span></section>
      <section class="content-panel content-panel--flush">
        <ElTable :data="items" row-key="key" class="data-table" empty-text="没有待办">
          <ElTableColumn label="类型" width="130"><template #default="{ row }: { row: (typeof items)[number] }"><StatusTag :tone="row.tone">{{ row.kind }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="内容" min-width="320"><template #default="{ row }: { row: (typeof items)[number] }"><div class="stack-cell"><span>{{ row.what }}</span><span v-if="row.why" class="muted why">{{ row.why }}</span></div></template></ElTableColumn>
          <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: (typeof items)[number] }"><RouterLink v-if="row.to" :to="row.to" :aria-label="`${row.action ?? '查看'} ${row.what}`">{{ row.action ?? '查看' }}</RouterLink></template></ElTableColumn>
        </ElTable>
      </section>
    </template>
  </div>
</template>

<style scoped>
b { color: var(--color-text-heading); font-weight: 600; }
.info { color: var(--color-primary); }
.danger { color: var(--color-danger-strong); }
.warning { color: var(--color-warning-strong); }
.why { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; white-space: pre-line; }
</style>
