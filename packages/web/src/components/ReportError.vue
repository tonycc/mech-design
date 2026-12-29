<script setup lang="ts">
import { computed, ref } from 'vue';
import { REPORT_STATUS, REPORT_TONE } from '../lib/labels.ts';
import { loadReports, reloadReports, reports } from '../lib/reports.ts';
import { can } from '../lib/session.ts';
import ReportDialog from './ReportDialog.vue';
import StatusTag from './StatusTag.vue';

/** 默认插槽放这条内容的其他操作 */
const props = defineProps<{ targetId: string; label: string }>();
const mine = computed(() => reports.value.filter((r) => r.targetId === props.targetId));
const open = computed(() => mine.value.filter((r) => r.status === 'open' || r.status === 'corrected_pending'));
const handled = computed(() => mine.value.filter((r) => r.status !== 'open' && r.status !== 'corrected_pending'));
const writing = ref(false);
void loadReports();
</script>

<template>
  <div class="reports">
    <div class="actions">
      <button v-if="can('report')" class="text-link" :aria-label="`报告错误：${label}`" @click="writing = true">报告错误</button>
      <slot />
    </div>
    <p v-for="r in open" :key="r.id"><StatusTag :tone="REPORT_TONE[r.status]">{{ r.status === 'open' ? '有人报错' : REPORT_STATUS[r.status] }}</StatusTag><span class="text">{{ r.description }}</span><span class="muted">{{ r.reportedBy }} {{ r.reportedOn }}</span></p>
    <details v-if="handled.length">
      <summary class="muted">已处理的报错（{{ handled.length }}）</summary>
      <template v-for="r in handled" :key="r.id">
        <p><StatusTag :tone="REPORT_TONE[r.status]">{{ REPORT_STATUS[r.status] }}</StatusTag><span class="text">{{ r.description }}</span><span class="muted">{{ r.reportedBy }} {{ r.reportedOn }}</span></p>
        <p><span class="text">{{ r.resolutionNote }}</span><span class="muted">{{ r.resolvedBy }} {{ r.resolvedOn }}</span></p>
      </template>
    </details>
    <ReportDialog v-if="writing" :target-id="targetId" :label="label" @saved="reloadReports" @close="writing = false" />
  </div>
</template>

<style scoped>
.reports { display: grid; justify-items: start; gap: 6px; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; }
p { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-top: 4px; }
.text { max-width: 80ch; overflow-wrap: anywhere; white-space: pre-line; }
summary { cursor: pointer; }
</style>
