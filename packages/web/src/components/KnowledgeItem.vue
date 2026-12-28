<script setup lang="ts">
import { isReviewed, requiresApproval } from '@mech-design/shared/review-state';
import { computed } from 'vue';
import type { Api } from '../lib/api.ts';
import ApproveKnowledge from './ApproveKnowledge.vue';
import HistoryLink from './HistoryLink.vue';
import DisableKnowledge, { type Disabled } from './DisableKnowledge.vue';
import KnowledgeReview from './KnowledgeReview.vue';
import MarkedText from './MarkedText.vue';
import ReportError from './ReportError.vue';
import StatusTag from './StatusTag.vue';

const props = defineProps<{ item: Omit<Api['knowledge'][number], 'disabled'> & { disabled?: Disabled | null }; words?: string[] | undefined }>();
const reviewed = computed(() => isReviewed(props.item));
/** 已经随引文列出的来源，不再列一遍 */
const links = computed(() => props.item.links.filter((l) => !props.item.quotes.some((q) => q.link.label === l.label)));
const patentLink = (docId: string, claimNo: number | null) => `/patent/${encodeURIComponent(docId)}${claimNo ? `/${claimNo}` : ''}`;
</script>

<template>
  <article class="panel-item">
    <p>
      <StatusTag v-if="item.disabled" tone="neutral" class="flag">已停用</StatusTag><StatusTag v-if="!reviewed" tone="warning" class="flag">未经人工核对</StatusTag><MarkedText :text="item.statement" :words="words" /><StatusTag v-if="item.sourceChanged" tone="warning" class="changed">来源已变</StatusTag>
      <span v-if="item.value !== null" class="value tabular">{{ item.value }} {{ item.unit === '1' ? '' : item.unit }}</span>
    </p>
    <p v-for="(q, i) in item.quotes" :key="i"><span class="original" :lang="q.language ?? undefined">{{ q.text }}</span> <RouterLink v-if="q.link.docId" :to="patentLink(q.link.docId, q.link.claimNo)" class="from">{{ q.link.label }}</RouterLink></p>
    <p v-if="item.literalCheck"><MarkedText :text="item.literalCheck" :words="words" /></p>
    <p v-if="item.requiredMeasure">{{ item.requiredMeasure.startsWith('说明') ? '须' : '须说明：' }}<MarkedText :text="item.requiredMeasure" :words="words" /></p>
    <p class="muted">{{ item.conditions }}<br />{{ item.credibility }}{{ reviewed ? `；${item.reviewedBy} ${requiresApproval(item.kind) ? '已审定' : '已核对'} ${item.reviewedOn}` : requiresApproval(item.kind) ? '；研发负责人未审定' : '' }}{{ item.severity ? `，严重度${item.severity}` : '' }}</p>
    <div v-if="links.length" class="sources">
      <template v-for="l in links" :key="l.label">
        <RouterLink v-if="l.docId" :to="patentLink(l.docId, l.claimNo)">{{ l.label }}</RouterLink>
        <span v-else>{{ l.label }}</span>
      </template>
    </div>
    <slot />
    <ReportError class="report" :target-id="item.recordId" :label="item.statement"><KnowledgeReview :item="item" /><ApproveKnowledge :item="item" /><DisableKnowledge :record-id="item.recordId" :label="item.statement" :disabled="item.disabled" /><HistoryLink kind="knowledge" :record-id="item.recordId" :label="item.statement" /></ReportError>
  </article>
</template>

<style scoped>
p { max-width: 80ch; margin-bottom: 6px; }
.flag { margin-right: 10px; }
.changed { margin-left: 10px; }
.from { margin-left: 6px; white-space: nowrap; }
.report { margin-top: 8px; }
.value { margin-left: 10px; }
.sources { display: flex; flex-wrap: wrap; gap: 4px 12px; }
</style>
