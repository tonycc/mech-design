<script setup lang="ts">
import type { HistoryEntry } from '@mech-design/shared/record-history';

/** 由谁或哪个任务改的 */
defineProps<{ entry: HistoryEntry }>();
</script>

<template>
  <span v-if="entry.by">{{ entry.by }}</span>
  <RouterLink v-else-if="entry.jobId && entry.jobExists" :to="`/jobs/${entry.jobId}`">任务 {{ entry.jobId }}</RouterLink>
  <span v-else>{{ entry.jobId ? `任务 ${entry.jobId}` : '程序' }}</span>
</template>
