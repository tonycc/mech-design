<script setup lang="ts">
import type { Api } from '../lib/api.ts';
import MarkedText from './MarkedText.vue';
import StatusTag from './StatusTag.vue';

/** 没有摘要的用各件独立权利要求的原文代替，没有取到原文的用标题 */
defineProps<{ summary: Api['patent']['summary']; title: string; words?: string[] | undefined }>();
</script>

<template>
  <div class="panel-item summary">
    <template v-if="summary.text">
      <MarkedText :text="summary.text" :words="words" />
      <div v-if="summary.problem" class="muted">复核指出：{{ summary.problem }}</div>
    </template>
    <template v-else>
      <StatusTag tone="warning">没有摘要</StatusTag><span v-if="!summary.claims.length">　{{ title }}（未取到原文）</span>
      <div v-for="c in summary.claims" :key="`${c.docId} ${c.claimNo}`" class="claim"><span class="mono">{{ c.publication }}</span> 权利要求 {{ c.claimNo }}<div class="original" :lang="c.language"><MarkedText :text="c.text" :words="words" /></div></div>
    </template>
  </div>
</template>

<style scoped>
.summary { white-space: pre-line; }
.claim { margin-top: 8px; }
</style>
