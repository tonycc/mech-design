<script setup lang="ts">
import { JOB_STEP_NAME, type JobStep, STEPS_OF } from '@mech-design/shared/job';
import { pageRanges, type UploadProcess } from '@mech-design/shared/upload';
import { ElMessageBox } from 'element-plus';
import { computed, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { JOB_KIND, JOB_STATE, JOB_TONE, jobName, LOG_LEVEL, timeText } from '../lib/labels.ts';
import { pageTitle } from '../lib/state.ts';

const route = useRoute();
const router = useRouter();
const { data, error, loading, reload } = useApi<Api['job']>(() => (route.params.id ? { path: `jobs/${String(route.params.id)}` } : null));
usePolling(() => data.value?.state === 'queued' || data.value?.state === 'running', () => loading.value, reload);
const { busy, failure, retry, close } = useJobActions(reload);
watchEffect(() => { if (data.value) pageTitle.value = jobName(data.value); });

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
type Result = NonNullable<Api['job']['document']>;
type Conclusion = Pick<Result['conclusions'][number], 'id' | 'statement' | 'language' | 'reason' | 'recordId' | 'reviewItemId' | 'dropped' | 'sameModel'> & { quotes: { where: string; text: string }[]; literalCheck?: string | null; sameAs?: string | null; open?: boolean };
const conclusions = computed<Conclusion[]>(() => data.value?.document?.conclusions ?? data.value?.extraction?.conclusions ?? []);
/** 处理到第几页 */
const progress = computed(() => {
  const d = data.value?.document;
  if (!d || data.value!.state === 'done') return '';
  if (d.toExtract) return `已读 ${d.total - d.toExtract} / ${d.total} ${d.unit}`;
  if (d.toScan) return `已识别 ${d.scans - d.toScan} / ${d.scans} ${d.unit}`;
  return d.ready ? `已拆 ${d.split} / ${d.ready} ${d.unit}` : '';
});
/** 再处理一次，另起一个任务 */
async function again(redo: UploadProcess['redo']) {
  if (busy.value) return;
  busy.value = true;
  failure.value = '';
  try {
    const { jobId } = await saveApi<Api['uploadProcessed']>('POST', `uploads/${data.value!.document!.uploadId}/process`, { redo });
    await router.push(`/jobs/${jobId}`);
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function redoAll() {
  const d = data.value!.document!;
  const unclear = d.unclear.length ? `，${d.unclear.length} ${d.unit}识别不清的先重新识别` : '';
  try {
    await ElMessageBox.confirm(`重新拆解全部 ${d.ready + d.unclear.length + d.failed.length} ${d.unit}${unclear}。没有核对过、很确定是同一件事的换成新的，其余换了说法的进入待处理`, '重新处理', { confirmButtonText: '重新处理', cancelButtonText: '取消' });
  } catch {
    return;
  }
  await again('all');
}
const quoted = (c: Conclusion) => [...new Set(c.quotes.map((q) => (q.where === 'description' ? '说明书' : q.where.replace('#', ' 权利要求 '))))].join('、');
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
        <span v-else-if="data.title && data.kind !== 'label'">{{ data.title }}</span>
        <span v-if="progress" class="tabular">{{ progress }}</span>
        <div v-if="data.state === 'failed'" class="actions">
          <ElButton :disabled="busy" @click="close(data.id, jobName(data))">关闭</ElButton>
          <ElButton type="primary" :loading="busy" @click="retry(data.id)">重试</ElButton>
        </div>
        <div v-else-if="data.document?.processed && data.state === 'done'" class="actions">
          <ElButton :loading="busy" @click="redoAll">重新处理</ElButton>
        </div>
      </section>
      <ElAlert v-if="data.problem" :type="data.state === 'failed' ? 'error' : 'info'" :closable="false" :title="data.problem" class="problem" />
      <section v-for="s in steps" :key="s.name" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">{{ JOB_STEP_NAME[s.name] }}</h2><StatusTag :tone="TONE[s.state as keyof typeof TONE]">{{ label(s as { name: JobStep; state: keyof typeof TONE }) }}</StatusTag></div>
        <ul v-if="s.logs.length" class="logs">
          <li v-for="l in s.logs" :key="l.id" :class="l.level"><span class="tabular muted">{{ timeText(l.loggedAt) }}</span><span class="message"><b v-if="l.level !== 'ok'">{{ LOG_LEVEL[l.level] }}</b>{{ l.message }}</span></li>
        </ul>
      </section>
      <section v-if="data.document?.failed.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">没有处理的{{ data.document.unit }} {{ data.document.failed.length }}</h2><ElButton v-if="data.document.processed" size="small" :loading="busy" @click="again('failed')">重试</ElButton></div>
        <ul class="logs"><li v-for="p in data.document.failed" :key="p.no"><span class="tabular">第 {{ p.no }} {{ data.document.unit }}</span><span class="message">{{ p.problem }}</span></li></ul>
      </section>
      <section v-if="data.document?.pictures.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">图片里的文字没有识别</h2><span class="tabular">第 {{ pageRanges(data.document.pictures) }} {{ data.document.unit }}</span></div>
      </section>
      <section v-if="data.document?.unclear.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">识别不清的页 {{ data.document.unclear.length }}</h2><ElButton v-if="data.document.processed" size="small" :loading="busy" @click="again('unclear')">重新识别</ElButton></div>
        <ul class="logs"><li v-for="p in data.document.unclear" :key="p.no"><span class="tabular">第 {{ p.no }} {{ data.document.unit }}</span><span class="message">{{ p.problem }}</span></li></ul>
      </section>
      <section v-if="data.knowledge" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title"><RouterLink :to="`/jobs/${data.knowledge.id}`">提炼设计知识</RouterLink></h2><StatusTag :tone="JOB_TONE[data.knowledge.state]">{{ JOB_STATE[data.knowledge.state] }}</StatusTag></div>
      </section>
      <section v-if="data.extraction?.gaps.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">说明书里没有提炼的段落 {{ data.extraction.gaps.length }}</h2></div>
        <ul class="gaps"><li v-for="(g, i) in data.extraction.gaps" :key="i"><span class="original">{{ g.text }}……</span><br />{{ g.problem }}</li></ul>
      </section>
      <section v-if="conclusions.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">结论 {{ conclusions.length }}</h2></div>
        <ElTable :data="conclusions" row-key="id" class="data-table">
          <ElTableColumn label="原文" min-width="300">
            <template #default="{ row }: { row: Conclusion }"><div class="stack-cell"><span class="muted">{{ quoted(row) }}</span><span v-for="(q, i) in row.quotes" :key="i" class="original" :lang="row.language ?? undefined">{{ q.text }}</span></div></template>
          </ElTableColumn>
          <ElTableColumn label="结论" min-width="300">
            <template #default="{ row }: { row: Conclusion }"><div class="stack-cell"><span>{{ row.statement || '没有写明结论' }}</span><span v-if="row.literalCheck">{{ row.literalCheck }}</span><span v-if="row.reason" class="message muted">{{ row.reason }}</span><span v-if="row.sameAs" class="muted">已有相同的，没有另建</span></div></template>
          </ElTableColumn>
          <ElTableColumn label="状态" width="130">
            <template #default="{ row }: { row: Conclusion }">
              <RouterLink v-if="row.recordId" :to="{ path: '/knowledge', query: { at: row.recordId } }" class="mono">{{ row.recordId }}</RouterLink>
              <StatusTag v-else-if="row.dropped" tone="neutral">不收录</StatusTag>
              <RouterLink v-if="row.open || (!row.recordId && !row.dropped && row.reviewItemId)" :to="{ path: '/review', query: { at: `conclusion-${row.reviewItemId}` } }"><StatusTag tone="warning">待处理</StatusTag></RouterLink>
              <StatusTag v-else-if="!row.recordId && !row.dropped" tone="neutral">未发布</StatusTag>
              <StatusTag v-if="row.sameModel" tone="warning" class="same">同模型复核</StatusTag>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
    </template>
  </div>
</template>

<style scoped>
.actions { display: flex; margin-left: auto; }
.same { display: flex; width: fit-content; margin-top: 4px; }
.problem :deep(.el-alert__title), .message { white-space: pre-line; overflow-wrap: anywhere; }
.gaps { margin: 0; padding: 8px 16px; list-style: none; }
.gaps li { padding: 5px 0; }
.logs { margin: 0; padding: 8px 16px; list-style: none; }
.logs li { display: grid; padding: 5px 0; grid-template-columns: 130px 1fr; gap: 12px; }
.logs b { margin-right: 8px; font-weight: 500; }
.warn b { color: var(--color-warning-strong); }
.bad b { color: var(--color-danger-strong); }
@media (max-width: 820px) { .logs li { grid-template-columns: 1fr; gap: 0; } }
</style>
