<script setup lang="ts">
import type { Api } from '../lib/api.ts';
import DisableKnowledge, { type Disabled } from './DisableKnowledge.vue';
import MarkedText from './MarkedText.vue';
import ReportError from './ReportError.vue';
import StatusTag from './StatusTag.vue';

defineProps<{ item: Omit<Api['knowledge'][number], 'disabled'> & { disabled?: Disabled | null }; words?: string[] | undefined }>();
const patentLink = (docId: string, claimNo: number | null) => `/patent/${encodeURIComponent(docId)}${claimNo ? `/${claimNo}` : ''}`;
</script>

<template>
  <article class="panel-item">
    <p>
      <StatusTag v-if="item.disabled" tone="neutral" class="flag">已停用</StatusTag><StatusTag v-if="!item.reviewedBy" tone="warning" class="flag">未经人工核对</StatusTag><MarkedText :text="item.statement" :words="words" />
      <span v-if="item.value !== null" class="value tabular">{{ item.value }} {{ item.unit === '1' ? '' : item.unit }}</span>
    </p>
    <p v-if="item.literalCheck"><MarkedText :text="item.literalCheck" :words="words" /></p>
    <p v-if="item.requiredMeasure">{{ item.requiredMeasure.startsWith('说明') ? '须' : '须说明：' }}<MarkedText :text="item.requiredMeasure" :words="words" /></p>
    <p class="muted">{{ item.conditions }}<br />{{ item.credibility }}；{{ item.reviewedBy ? `${item.reviewedBy}已核对` : '研发负责人未核对' }}{{ item.severity ? `，严重度${item.severity}` : '' }}</p>
    <div class="sources">
      <template v-for="l in item.links" :key="l.label">
        <RouterLink v-if="l.docId" :to="patentLink(l.docId, l.claimNo)">{{ l.label }}</RouterLink>
        <span v-else>{{ l.label }}</span>
      </template>
    </div>
    <slot />
    <ReportError class="report" :target-id="item.recordId" :label="item.statement"><DisableKnowledge :record-id="item.recordId" :label="item.statement" :disabled="item.disabled" /></ReportError>
  </article>
</template>

<style scoped>
p { max-width: 80ch; margin-bottom: 6px; }
.flag { margin-right: 10px; }
.report { margin-top: 8px; }
.value { margin-left: 10px; }
.sources { display: flex; flex-wrap: wrap; gap: 4px 12px; }
</style>
