<script setup lang="ts">
import { JOB_STEP_NAME, type JobStep, STEPS_OF } from '@mech-design/shared/job';
import { computed, watchEffect } from 'vue';
import { useRoute } from 'vue-router';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { JOB_KIND, JOB_STATE, JOB_TONE, LOG_LEVEL, timeText } from '../lib/labels.ts';
import { pageTitle } from '../lib/state.ts';

const route = useRoute();
const { data, error, loading, reload } = useApi<Api['job']>(() => (route.params.id ? { path: `jobs/${String(route.params.id)}` } : null));
usePolling(() => data.value?.state === 'queued' || data.value?.state === 'running', () => loading.value, reload);
const { busy, failure, retry, close } = useJobActions(reload);
watchEffect(() => { if (data.value) pageTitle.value = data.value.request; });

/** 没有用到的步骤不列；还没走到的照列 */
const steps = computed(() => {
  if (!data.value) return [];
  const { kind, step, state, logs } = data.value;
  const all = STEPS_OF[kind];
  const at = state === 'done' ? all.length : all.indexOf(step);
  return all
    .map((name, i) => ({ name, state: i < at ? 'ok' : i > at ? 'later' : state === 'failed' ? 'bad' : 'on', logs: logs.filter((l) => l.step === name) }))
    .filter((s, i) => (s.name === 'place' || state === 'done' ? s.logs.length || (i === at) : true));
});
const TONE = { ok: 'success', on: 'info', bad: 'danger', later: 'neutral' } as const;
const label = (s: { name: JobStep; state: keyof typeof TONE }) => (s.state === 'on' ? JOB_STATE[data.value!.state] : { ok: '完成', bad: '失败', later: '未开始' }[s.state]);
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
      <section class="content-panel overview-strip">
        <StatusTag :tone="JOB_TONE[data.state]">{{ JOB_STATE[data.state] }}</StatusTag>
        <span>{{ JOB_KIND[data.kind] }}</span>
        <span class="tabular">{{ timeText(data.finishedAt ?? data.startedAt) }}</span>
        <RouterLink v-if="data.familyId && data.title" :to="`/family/${encodeURIComponent(data.familyId)}`">{{ data.title }}</RouterLink>
        <div v-if="data.state === 'failed'" class="actions">
          <ElButton :disabled="busy" @click="close(data.id, data.request)">关闭</ElButton>
          <ElButton type="primary" :loading="busy" @click="retry(data.id)">重试</ElButton>
        </div>
      </section>
      <ElAlert v-if="data.problem" :type="data.state === 'failed' ? 'error' : 'info'" :closable="false" :title="data.problem" class="problem" />
      <section v-for="s in steps" :key="s.name" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ JOB_STEP_NAME[s.name] }}</h2><StatusTag :tone="TONE[s.state as keyof typeof TONE]">{{ label(s as { name: JobStep; state: keyof typeof TONE }) }}</StatusTag></div>
        <ul v-if="s.logs.length" class="logs">
          <li v-for="l in s.logs" :key="l.id" :class="l.level"><span class="tabular muted">{{ timeText(l.loggedAt) }}</span><span class="message"><b v-if="l.level !== 'ok'">{{ LOG_LEVEL[l.level] }}</b>{{ l.message }}</span></li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.actions { display: flex; margin-left: auto; }
.problem :deep(.el-alert__title), .message { white-space: pre-line; overflow-wrap: anywhere; }
.logs { margin: 0; padding: 8px 16px; list-style: none; }
.logs li { display: grid; padding: 5px 0; grid-template-columns: 130px 1fr; gap: 12px; }
.logs b { margin-right: 8px; font-weight: 500; }
.warn b { color: var(--color-warning-strong); }
.bad b { color: var(--color-danger-strong); }
@media (max-width: 820px) { .logs li { grid-template-columns: 1fr; gap: 0; } }
</style>
