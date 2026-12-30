<script setup lang="ts">
import { ref } from 'vue';
import { useRoute } from 'vue-router';
import HandleReportDialog from '../components/HandleReportDialog.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, useApi } from '../lib/api.ts';
import { REPORT_STATUS, REPORT_TARGET, REPORT_TONE } from '../lib/labels.ts';
import { domainName } from '../lib/state.ts';
import { usePages } from '../lib/pages.ts';
import { useSought } from '../lib/sought.ts';

type Report = Api['reportsToHandle']['reports'][number];
const route = useRoute();
const { data, error, loading, reload } = useApi<Api['reportsToHandle']>(() => ({ path: 'reports/handling' }));
const paged = usePages(() => data.value?.reports ?? [], { at: (r) => `report-${r.id}` === route.query.at });
useSought(data);
const handling = ref<Report | null>(null);
/** 没保存也重新读取：可能已由别人处理 */
const closed = () => {
  handling.value = null;
  void reload();
};
const link = (r: Report) => (r.targetType === 'knowledge' ? `/knowledge/${r.target?.knowledge?.kind ?? ''}?at=${encodeURIComponent(r.targetId)}` : `/${r.targetType}/${encodeURIComponent(r.targetId)}`);
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <section v-else class="content-panel content-panel--flush">
      <ElTable :data="paged.rows" row-key="id" class="data-table" empty-text="没有报错">
        <ElTableColumn label="报错" min-width="260">
          <template #default="{ row }: { row: Report }"><div :id="`report-${row.id}`" class="stack-cell"><span class="text">{{ row.description }}</span><span class="muted">{{ row.reportedBy }}{{ row.reportedVia ? `，令牌“${row.reportedVia}”` : '' }} <span class="tabular day">{{ row.reportedOn }}</span></span></div></template>
        </ElTableColumn>
        <ElTableColumn label="内容" min-width="260">
          <template #default="{ row }: { row: Report }">
            <div class="stack-cell">
              <RouterLink v-if="row.target && !row.target.disabled" :to="link(row)">{{ row.target.label }}</RouterLink><span v-else>{{ row.target?.label ?? '已移除' }}</span>
              <span v-if="row.target?.disabled"><StatusTag tone="neutral">已停用</StatusTag></span>
              <span class="muted">{{ REPORT_TARGET[row.targetType] }} <span class="mono">{{ row.targetId }}</span></span>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn label="品类" min-width="120"><template #default="{ row }: { row: Report }">{{ row.domainId && domainName(row.domainId) }}</template></ElTableColumn>
        <ElTableColumn label="状态" min-width="220">
          <template #default="{ row }: { row: Report }">
            <div class="stack-cell">
              <span class="tags"><StatusTag :tone="REPORT_TONE[row.status]">{{ REPORT_STATUS[row.status] }}</StatusTag><StatusTag v-if="row.changed" tone="info">报告后已改过</StatusTag><StatusTag v-if="row.unchanged" tone="warning">内容还没有改</StatusTag></span>
              <template v-if="row.status !== 'open'"><span class="text">{{ row.resolutionNote }}</span><span class="muted">{{ row.resolvedBy }} {{ row.resolvedOn }}</span></template>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Report }"><button v-if="row.status === 'open' || row.unchanged" class="text-link" :aria-label="`处理：${row.description}`" @click="handling = row">处理</button></template></ElTableColumn>
      </ElTable>
      <ListPages :pages="paged" />
    </section>
    <HandleReportDialog v-if="handling && data" :report="handling" :can-correct="data.canCorrect" @close="closed" />
  </div>
</template>

<style scoped>
.day { white-space: nowrap; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; }
.text { white-space: pre-line; }
</style>
