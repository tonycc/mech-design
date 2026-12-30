<script setup lang="ts">
import { JOB_STEP_NAME } from '@mech-design/shared/job';
import { isDocumentKind, UPLOAD_KIND_NAME } from '@mech-design/shared/upload';
import { ElMessage } from 'element-plus';
import { ref } from 'vue';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import UploadDialog from '../components/UploadDialog.vue';
import { type Api, useApi } from '../lib/api.ts';
import { useJobActions, usePolling } from '../lib/jobs.ts';
import { currentWording, jobTag, timeText } from '../lib/labels.ts';
import { useWantedPage } from '../lib/pages.ts';
import { domainName } from '../lib/state.ts';

type UploadRow = Api['uploads']['rows'][number];
const { wanted, show } = useWantedPage();
const { data, error, loading, reload } = useApi<Api['uploads']>(() => ({ path: 'uploads', query: { page: wanted.value } }));
const working = (row: UploadRow) => row.jobState === 'queued' || row.jobState === 'running';
usePolling(() => Boolean(data.value?.rows.some(working)), () => loading.value, reload);
const { busy, failure, act, retry } = useJobActions(reload);
/** 还没有处理，也没有任务在做的；任务关闭后可以重新开始 */
const waiting = (row: UploadRow) => isDocumentKind(row.kind) && !row.processedAt && (!row.jobState || row.jobState === 'closed');
const nameOf = (row: UploadRow) => row.fileName ?? row.title;
const sourceOf = (row: UploadRow) => [row.kind === 'patent' ? '' : row.title, row.authorOrPublisher, row.edition].filter(Boolean).join('，');

const adding = ref(false);
const saved = async (message: string) => {
  ElMessage.success(message);
  // 刚上传的在第一页
  if (wanted.value) await show(1);
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <section v-else class="content-panel content-panel--flush">
      <div class="panel-header"><span class="muted">{{ data.total }} 个文件</span><ElButton type="primary" class="panel-end" @click="adding = true">上传文件</ElButton></div>
      <ElTable :data="data.rows" row-key="id" class="data-table" empty-text="还没有上传文件">
        <ElTableColumn label="文件" min-width="150">
          <template #default="{ row }: { row: UploadRow }">
            <div class="stack-cell">
              <RouterLink v-if="row.jobId && row.jobState" :to="`/jobs/${row.jobId}`">{{ nameOf(row) }}</RouterLink>
              <a v-else-if="row.path" :href="`/api/uploads/${row.id}/original`" target="_blank" rel="noopener">{{ nameOf(row) }}</a>
              <span v-else>{{ nameOf(row) }}</span>
              <a v-if="row.url" :href="row.url" target="_blank" rel="noopener noreferrer" class="muted mono">{{ row.url }}</a>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn label="编号" min-width="100"><template #default="{ row }: { row: UploadRow }"><span class="mono">{{ row.refId ?? row.publication ?? '' }}</span></template></ElTableColumn>
        <ElTableColumn label="品类" min-width="90"><template #default="{ row }: { row: UploadRow }">{{ domainName(row.domainId) }}</template></ElTableColumn>
        <ElTableColumn label="类型" width="70"><template #default="{ row }: { row: UploadRow }">{{ UPLOAD_KIND_NAME[row.kind] }}</template></ElTableColumn>
        <ElTableColumn label="来源" min-width="130"><template #default="{ row }: { row: UploadRow }">{{ sourceOf(row) }}</template></ElTableColumn>
        <ElTableColumn label="上传" width="112"><template #default="{ row }: { row: UploadRow }"><span class="tabular">{{ timeText(row.uploadedAt) }}</span></template></ElTableColumn>
        <ElTableColumn label="当前步骤" width="100"><template #default="{ row }: { row: UploadRow }">{{ row.jobStep && (working(row) || row.jobState === 'failed') ? JOB_STEP_NAME[row.jobStep] : '' }}</template></ElTableColumn>
        <ElTableColumn label="状态" min-width="140">
          <template #default="{ row }: { row: UploadRow }">
            <div class="stack-cell">
              <span><StatusTag v-if="row.jobState" :tone="jobTag({ state: row.jobState, textless: row.textless }).tone">{{ jobTag({ state: row.jobState, textless: row.textless }).label }}</StatusTag><StatusTag v-else-if="waiting(row)" tone="neutral">未处理</StatusTag><StatusTag v-else tone="success">已保存</StatusTag></span>
              <span v-if="row.jobProblem" class="muted problem">{{ currentWording(row.jobProblem) }}</span>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn label="操作" width="80" fixed="right">
          <template #default="{ row }: { row: UploadRow }">
            <button v-if="waiting(row)" class="text-link" :disabled="busy" :aria-label="`开始处理 ${nameOf(row)}`" @click="act(`uploads/${row.id}/process`)">开始处理</button>
            <button v-else-if="row.jobState === 'failed'" class="text-link" :disabled="busy" :aria-label="`重试 ${nameOf(row)}`" @click="retry(row.actId!)">重试</button>
          </template>
        </ElTableColumn>
      </ElTable>
      <ListPages :pages="{ ...data, show }" />
    </section>
    <UploadDialog v-if="adding" @saved="saved" @close="adding = false" />
  </div>
</template>

<style scoped>
.problem { white-space: pre-line; }
</style>
