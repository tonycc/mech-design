<script setup lang="ts">
import { requiresApproval } from '@mech-design/shared/review-state';
import { computed } from 'vue';
import type { Api } from '../lib/api.ts';
import { reviewOf } from '../lib/review.ts';
import KnowledgeReview from './KnowledgeReview.vue';
import MarkedText from './MarkedText.vue';
import StatusTag from './StatusTag.vue';

const props = defineProps<{ item: Api['knowledge'][number]; words?: string[] | undefined }>();
const reviewed = computed(() => reviewOf(props.item));
const patentLink = (docId: string, claimNo: number | null) => `/patent/${encodeURIComponent(docId)}${claimNo ? `/${claimNo}` : ''}`;
</script>

<template>
  <article class="panel-item">
    <p>
      <StatusTag v-if="!reviewed" tone="warning" class="flag">未经人工核对</StatusTag><MarkedText :text="item.statement" :words="words" />
      <span v-if="item.value !== null" class="value tabular">{{ item.value }} {{ item.unit === '1' ? '' : item.unit }}</span>
    </p>
    <p v-if="item.literalCheck"><MarkedText :text="item.literalCheck" :words="words" /></p>
    <p v-if="item.requiredMeasure">{{ item.requiredMeasure.startsWith('说明') ? '须' : '须说明：' }}<MarkedText :text="item.requiredMeasure" :words="words" /></p>
    <p class="muted">{{ item.conditions }}<br />{{ item.credibility }}{{ reviewed ? `；${reviewed.reviewedBy} 已核对 ${reviewed.reviewedOn}` : requiresApproval(item.kind) ? '；研发负责人未审定' : '' }}{{ item.severity ? `，严重度${item.severity}` : '' }}</p>
    <div class="sources">
      <template v-for="l in item.links" :key="l.label">
        <RouterLink v-if="l.docId" :to="patentLink(l.docId, l.claimNo)">{{ l.label }}</RouterLink>
        <span v-else>{{ l.label }}</span>
      </template>
      <KnowledgeReview :item="item" />
    </div>
    <slot />
  </article>
</template>

<style scoped>
p { max-width: 80ch; margin-bottom: 6px; }
.flag { margin-right: 10px; }
.value { margin-left: 10px; }
.sources { display: flex; flex-wrap: wrap; gap: 4px 12px; }
</style>
