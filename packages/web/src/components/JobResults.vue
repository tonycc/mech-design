<script setup lang="ts">
import { JOB_STEP_NAME } from '@mech-design/shared/job';
import type { Api } from '../lib/api.ts';
import { type Progress, resultsOf } from '../lib/job-steps.ts';
import { currentWording, LOG_LEVEL, timeText } from '../lib/labels.ts';

defineProps<{ task: Progress; logs: Api['jobLogs'] }>();
</script>

<template>
  <dl>
    <template v-for="s in resultsOf(task, logs)" :key="s.name">
      <dt><span class="tabular">{{ s.no }}</span>　{{ JOB_STEP_NAME[s.name] }}</dt>
      <dd><div v-for="l in s.logs" :key="l.id" :class="l.level" :title="timeText(l.loggedAt)"><b v-if="l.level !== 'ok'">{{ LOG_LEVEL[l.level] }}</b>{{ currentWording(l.message) }}</div><span v-if="!s.logs.length" class="note">{{ s.note }}</span></dd>
    </template>
  </dl>
</template>

<style scoped>
dl { display: grid; grid-template-columns: auto 1fr; gap: 10px 24px; margin: 0; padding: 14px 16px; }
dd { min-width: 0; margin: 0; overflow-wrap: anywhere; white-space: pre-line; }
b { margin-right: 8px; font-weight: 500; }
.note { color: var(--color-text-secondary); }
.warn b { color: var(--color-warning-strong); }
.bad b { color: var(--color-danger-strong); }
@media (max-width: 820px) { dl { grid-template-columns: 1fr; gap: 2px; } dd { margin-bottom: 8px; } }
</style>
