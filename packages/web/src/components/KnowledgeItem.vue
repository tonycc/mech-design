<script setup lang="ts">
import type { Api } from '../lib/api.ts';
import MarkedText from './MarkedText.vue';
import StatusTag from './StatusTag.vue';

defineProps<{ item: Api['knowledge'][number]; words?: string[] | undefined }>();
const patentLink = (docId: string, claimNo: number | null) => `/patent/${encodeURIComponent(docId)}${claimNo ? `/${claimNo}` : ''}`;
</script>

<template>
  <article class="panel-item">
    <p>
      <StatusTag v-if="!item.reviewedBy" tone="warning" class="flag">未经人工核对</StatusTag><MarkedText :text="item.statement" :words="words" />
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
  </article>
</template>

<style scoped>
p { max-width: 80ch; margin-bottom: 6px; }
.flag { margin-right: 10px; }
.value { margin-left: 10px; }
.sources { display: flex; flex-wrap: wrap; gap: 4px 12px; }
</style>
