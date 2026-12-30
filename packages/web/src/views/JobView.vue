<script setup lang="ts">
import { JOB_PAGE, JOB_STEP_NAME } from '@mech-design/shared/job';
import { pageRanges, UPLOAD_KIND_NAME, type UploadProcess } from '@mech-design/shared/upload';
import { ElMessageBox } from 'element-plus';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ListPages from '../components/ListPages.vue';
import LightTag from '../components/LightTag.vue';
import OriginalFile from '../components/OriginalFile.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { progressOf, type Step, STEP_TONE, stepLabel, stepsOf, stillGoing } from '../lib/job-steps.ts';
import { fromJob, JOB_LIST, useJobActions, usePolling } from '../lib/jobs.ts';
import { countryName, currentWording, JOB_KIND, JOB_STATE, JOB_TONE, jobName, LOG_LEVEL, timeText } from '../lib/labels.ts';
import { usePages } from '../lib/pages.ts';
import { pageHome, pageTitle } from '../lib/state.ts';

const route = useRoute();
const router = useRouter();
const { data, error, loading, reload } = useApi<Api['job']>(() => (route.params.id ? { path: `jobs/${String(route.params.id)}` } : null));
usePolling(() => Boolean(data.value && stillGoing(data.value)), () => loading.value, reload);
const { busy, failure, retry, close } = useJobActions(reload);
watch([data, () => route.path], () => {
  if (!data.value) return;
  const page = JOB_PAGE[data.value.kind];
  pageTitle.value = data.value.file ? (data.value.file.fileName ?? data.value.file.title) : jobName(data.value);
  pageHome.value = { nav: page, back: JOB_LIST[page] };
}, { flush: 'post' });

const file = computed(() => data.value?.file ?? null);
const showsFile = computed(() => route.query.show === 'original' && Boolean(file.value?.original));
type Patent = Api['job']['patents'][number];
const patentLink = (p: Patent, claims = false) => ({ path: `/patent/${encodeURIComponent(p.docId)}${claims ? '/claims' : ''}`, query: fromJob(data.value!) });

/** 逐页提取的文字，展开时才读 */
const reading = ref(false);
const { data: pages, error: pagesError, reload: readAgain } = useApi<Api['uploadPages']>(() => (reading.value && file.value ? { path: `uploads/${file.value.id}/pages` } : null));

const steps = computed<Step[]>(() => (data.value ? stepsOf(data.value) : []));
type Result = NonNullable<Api['job']['document']>;
type Conclusion = Pick<Result['conclusions'][number], 'id' | 'statement' | 'language' | 'reason' | 'recordId' | 'reviewItemId' | 'dropped' | 'sameModel'> & { quotes: { where: string; text: string }[]; literalCheck?: string | null; sameAs?: string | null; open?: boolean };
const conclusions = computed<Conclusion[]>(() => data.value?.document?.conclusions ?? data.value?.extraction?.conclusions ?? []);
type Related = Api['job']['related'][number];
const patents = usePages(() => data.value?.patents ?? [], { name: 'patents' });
const found = usePages(() => conclusions.value, { name: 'conclusions' });
const related = usePages(() => data.value?.related ?? [], { name: 'jobs' });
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
    await ElMessageBox.confirm(`重新拆解全部 ${d.ready + d.unclear.length + d.failed.length} ${d.unit}${unclear}。没有人改过、很确定是同一件事的换成新的，其余换了说法的进入待处理`, '重新处理', { confirmButtonText: '重新处理', cancelButtonText: '取消' });
  } catch {
    return;
  }
  await again('all');
}
const quoted = (c: Conclusion) => [...new Set(c.quotes.map((q) => (q.where === 'description' ? '说明书' : q.where.replace('#', ' 权利要求 '))))].join('、');
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
      <div v-if="file" class="tab-bar">
        <div class="status-tabs">
          <RouterLink class="status-tab" :class="{ active: !showsFile }" replace :to="{ path: route.path }">处理结果</RouterLink>
          <RouterLink v-if="file.original" class="status-tab" :class="{ active: showsFile }" replace :to="{ path: route.path, query: { show: 'original' } }">原件</RouterLink>
        </div>
        <div class="tab-end"><span>{{ UPLOAD_KIND_NAME[file.kind] }}</span><template v-if="file.kind !== 'patent'"><span v-if="file.fileName">{{ file.title }}</span><span v-if="file.authorOrPublisher">{{ file.authorOrPublisher }}</span><span v-if="file.edition">{{ file.edition }}</span></template><a v-if="file.url" :href="file.url" target="_blank" rel="noopener noreferrer">查看来源</a></div>
      </div>
      <OriginalFile v-if="showsFile" :path="`uploads/${file!.id}/original`" :format="file!.original!" :label="file!.fileName ?? file!.title" />
      <template v-else>
        <section v-if="data.patents.length" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">{{ data.patents[0]!.title }}　{{ data.patents.length }} 件专利</h2></div>
          <ElTable :data="patents.rows" row-key="docId" class="data-table">
            <ElTableColumn label="国家" width="90"><template #default="{ row }: { row: Patent }">{{ countryName(row.country) }}</template></ElTableColumn>
            <ElTableColumn label="公开号" min-width="150"><template #default="{ row }: { row: Patent }"><span class="mono">{{ row.publication }}</span></template></ElTableColumn>
            <ElTableColumn label="原文" width="110"><template #default="{ row }: { row: Patent }"><StatusTag v-if="row.parseState === 'not_fetched'" tone="warning">没有取到</StatusTag><RouterLink v-else :to="patentLink(row)" :aria-label="`查看原文 ${row.publication}`">查看原文</RouterLink><div v-if="row.pdf === 'absent' || row.pdf === 'failed'" class="muted">{{ row.pdf === 'absent' ? '没有 PDF' : 'PDF 没有取到' }}</div></template></ElTableColumn>
            <ElTableColumn label="权利要求" min-width="160"><template #default="{ row }: { row: Patent }">{{ row.claims ? `${row.claims} 条${row.independent.length ? `，独立项 ${row.independent.join('、')}` : ''}` : '' }}</template></ElTableColumn>
            <ElTableColumn label="技术特征" width="110"><template #default="{ row }: { row: Patent }"><RouterLink v-if="row.claims" :to="patentLink(row, true)" :aria-label="`技术特征 ${row.publication}`">{{ row.features ? `${row.features} 项` : row.type === 'design' ? '不拆解' : '未拆解' }}</RouterLink></template></ElTableColumn>
            <ElTableColumn label="法律状态" min-width="200"><template #default="{ row }: { row: Patent }"><div class="stack-cell"><span v-for="l in row.lights" :key="l.light + l.reason"><LightTag :light="l.light" :reason="l.reason" /><span v-if="l.countries > 1" class="muted tabular">　{{ l.countries }} 国</span></span></div></template></ElTableColumn>
          </ElTable>
          <ListPages :pages="patents" />
        </section>
        <section v-if="conclusions.length || data.knowledge?.state === 'done'" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">{{ data.document ? '拆出的结论' : '提炼的设计知识' }} {{ conclusions.length }}</h2></div>
          <ElTable :data="found.rows" row-key="id" class="data-table" empty-text="没有提炼出设计知识">
            <ElTableColumn label="原文" min-width="300">
              <template #default="{ row }: { row: Conclusion }"><div class="stack-cell"><span class="muted">{{ quoted(row) }}</span><span v-for="(q, i) in row.quotes" :key="i" class="original" :lang="row.language ?? undefined">{{ q.text }}</span></div></template>
            </ElTableColumn>
            <ElTableColumn label="结论" min-width="300">
              <template #default="{ row }: { row: Conclusion }"><div class="stack-cell"><span>{{ row.statement || '没有写明结论' }}</span><span v-if="row.literalCheck">{{ currentWording(row.literalCheck) }}</span><span v-if="row.reason" class="message muted">{{ currentWording(row.reason) }}</span><span v-if="row.sameAs" class="muted">已有相同的，没有另建</span></div></template>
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
          <ListPages :pages="found" />
        </section>
        <section class="content-panel content-panel--flush">
          <div class="panel-header">
            <h2 class="panel-title">处理过程</h2><StatusTag :tone="JOB_TONE[data.state]">{{ JOB_STATE[data.state] }}</StatusTag><span v-if="progress" class="tabular">{{ progress }}</span>
            <RouterLink v-if="!data.patents.length && data.familyId && data.title" :to="`/family/${encodeURIComponent(data.familyId)}`">{{ data.title }}</RouterLink>
            <span class="muted tabular panel-end">{{ JOB_KIND[data.kind] }}　{{ timeText(data.finishedAt ?? data.startedAt) }}</span>
            <ElButton v-if="data.document?.processed && data.state === 'done'" size="small" :loading="busy" @click="redoAll">重新处理</ElButton>
          </div>
          <div v-if="data.problem || data.state === 'failed'" class="panel-item why" :class="{ bad: data.state === 'failed' }">
            <span class="message">{{ currentWording(data.problem ?? '') }}</span>
            <div v-if="data.state === 'failed'" class="actions"><ElButton :disabled="busy" @click="close(data.id, jobName(data))">关闭</ElButton><ElButton type="primary" :loading="busy" @click="retry(data.id)">重试</ElButton></div>
          </div>
          <ElTable :data="steps" row-key="name" class="data-table steps">
            <ElTableColumn label="步骤" width="150"><template #default="{ row }: { row: Step }">{{ JOB_STEP_NAME[row.name] }}</template></ElTableColumn>
            <ElTableColumn label="状态" width="110"><template #default="{ row }: { row: Step }"><StatusTag :tone="STEP_TONE[row.state]">{{ stepLabel(row.state, data.state) }}</StatusTag></template></ElTableColumn>
            <ElTableColumn label="结果" min-width="320">
              <template #default="{ row }: { row: Step }">
                <div v-for="l in row.logs" :key="l.id" class="message" :class="l.level" :title="timeText(l.loggedAt)"><b v-if="l.level !== 'ok'">{{ LOG_LEVEL[l.level] }}</b>{{ currentWording(l.message) }}</div>
                <details v-if="row.name === 'extract' && data.document && data.document.total > data.document.toExtract" class="texts" @toggle="reading = ($event.target as HTMLDetailsElement).open">
                  <summary>提取的文字</summary>
                  <button v-if="pagesError" class="text-link" @click="readAgain">{{ pagesError }}，重试</button>
                  <span v-else-if="!pages" class="muted">正在读取…</span>
                  <template v-else><p v-for="p in pages" :key="p.no"><span class="muted tabular">第 {{ p.no }} {{ data.document.unit }}</span><br><span class="original text">{{ p.text }}</span></p></template>
                </details>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
        <section v-if="data.related.length > 1" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">全部任务 {{ data.related.length }}</h2></div>
          <ElTable :data="related.rows" row-key="id" class="data-table">
            <ElTableColumn label="任务类型" width="150"><template #default="{ row }: { row: Related }"><b v-if="row.id === data.id" aria-current="page">{{ JOB_KIND[row.kind] }}</b><RouterLink v-else :to="`/jobs/${row.id}`">{{ JOB_KIND[row.kind] }}</RouterLink></template></ElTableColumn>
            <ElTableColumn label="步骤" min-width="360">
              <template #default="{ row }: { row: Related }"><div class="progress"><StatusTag v-for="s in progressOf(row, row.steps)" :key="s.name" :tone="STEP_TONE[s.state]">{{ JOB_STEP_NAME[s.name] }}{{ s.state === 'ok' ? '' : `：${stepLabel(s.state, row.state)}` }}</StatusTag></div></template>
            </ElTableColumn>
            <ElTableColumn label="状态" width="110"><template #default="{ row }: { row: Related }"><StatusTag :tone="JOB_TONE[row.state]">{{ JOB_STATE[row.state] }}</StatusTag></template></ElTableColumn>
            <ElTableColumn label="日期" width="125"><template #default="{ row }: { row: Related }"><span class="tabular">{{ timeText(row.finishedAt ?? row.startedAt) }}</span></template></ElTableColumn>
          </ElTable>
          <ListPages :pages="related" />
        </section>
        <section v-if="data.document?.failed.length" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">没有处理的{{ data.document.unit }} {{ data.document.failed.length }}</h2><ElButton v-if="data.document.processed" size="small" :loading="busy" @click="again('failed')">重试</ElButton></div>
          <ul class="logs"><li v-for="p in data.document.failed" :key="p.no"><span class="tabular">第 {{ p.no }} {{ data.document.unit }}</span><span class="message">{{ currentWording(p.problem ?? '') }}</span></li></ul>
        </section>
        <section v-if="data.document?.pictures.length" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">图片里的文字没有识别</h2><span class="tabular">第 {{ pageRanges(data.document.pictures) }} {{ data.document.unit }}</span></div>
        </section>
        <section v-if="data.document?.unclear.length" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">识别不清的页 {{ data.document.unclear.length }}</h2><ElButton v-if="data.document.processed" size="small" :loading="busy" @click="again('unclear')">重新识别</ElButton></div>
          <ul class="logs"><li v-for="p in data.document.unclear" :key="p.no"><span class="tabular">第 {{ p.no }} {{ data.document.unit }}</span><span class="message">{{ currentWording(p.problem ?? '') }}</span></li></ul>
        </section>
        <section v-if="data.kind === 'knowledge' && data.extraction?.gaps.length" class="content-panel content-panel--flush">
          <div class="panel-header"><h2 class="panel-title">说明书里没有提炼的段落 {{ data.extraction.gaps.length }}</h2></div>
          <ul class="gaps"><li v-for="(g, i) in data.extraction.gaps" :key="i"><span class="original">{{ g.text }}……</span><br />{{ g.problem }}</li></ul>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.why { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; }
.why.bad { color: var(--color-danger-strong); background: var(--color-danger-light); }
.why + * { border-top: 1px solid var(--color-border); }
.actions { display: flex; margin-left: auto; }
.progress { display: flex; flex-wrap: wrap; gap: 6px; }
.same { display: flex; width: fit-content; margin-top: 4px; }
.message { white-space: pre-line; overflow-wrap: anywhere; }
.gaps { margin: 0; padding: 8px 16px; list-style: none; }
.gaps li { padding: 5px 0; }
.logs { margin: 0; padding: 8px 16px; list-style: none; }
.logs li { display: grid; padding: 5px 0; grid-template-columns: 130px 1fr; gap: 12px; }
.message b { margin-right: 8px; font-weight: 500; }
.texts summary { margin-top: 6px; color: var(--color-primary); cursor: pointer; }
.texts p { margin-top: 10px; }
.text { white-space: pre-wrap; }
.warn b { color: var(--color-warning-strong); }
.bad b { color: var(--color-danger-strong); }
@media (max-width: 820px) { .logs li { grid-template-columns: 1fr; gap: 0; } }
</style>
