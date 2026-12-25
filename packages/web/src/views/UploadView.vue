<script setup lang="ts">
import { UNITS } from '@mech-design/shared/units';
import {
  formatFromName, isDocumentKind, MANUAL_KNOWLEDGE_KINDS, ManualKnowledgeCreate, PatentListImport, SEVERITIES, UPLOAD_KIND_NAME, UPLOAD_KINDS, UPLOAD_MAX_BYTES, UploadCreate, type UploadKind,
} from '@mech-design/shared/upload';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { JOB_STATE, JOB_TONE, KNOWLEDGE_KIND, timeText } from '../lib/labels.ts';
import { catalog } from '../lib/state.ts';

type Tab = 'file' | 'list' | 'manual';
type UploadRow = Api['uploads'][number];

const route = useRoute();
const router = useRouter();
const tab = computed<Tab>(() => {
  const raw = String(route.params.tab ?? 'file');
  return raw === 'list' || raw === 'manual' ? raw : 'file';
});

const allDomains = computed(() => catalog.value?.domains ?? []);
const concreteDomains = computed(() => allDomains.value.filter((d) => d.id !== 'common'));
const domainName = (id: string) => allDomains.value.find((d) => d.id === id)?.name ?? id;
const slotsOf = (domainId: string) => allDomains.value.find((d) => d.id === domainId)?.slots ?? [];

const { data: uploads, error: uploadsError, loading: uploadsLoading, reload: reloadUploads } = useApi<Api['uploads']>(() => (tab.value === 'file' ? { path: 'uploads' } : null));
const { data: sources } = useApi<Api['dataSources']>(() => (tab.value === 'list' ? { path: 'data-sources' } : null));
const { data: manualSources, reload: reloadSources } = useApi<Api['manualSources']>(() => (tab.value === 'manual' ? { path: 'manual-sources' } : null));

const enabledSources = computed(() => (sources.value ?? []).filter((s) => s.state === 'enabled'));

interface Schema<T> {
  safeParse: (value: unknown) => { data?: T | undefined; error?: { issues: { path: PropertyKey[]; message: string }[] } | undefined };
}
function checkSchema<T>(schema: Schema<T>, value: unknown, bag: Record<string, string>): T | undefined {
  for (const k of Object.keys(bag)) delete bag[k];
  const result = schema.safeParse(value);
  for (const i of result.error?.issues ?? []) bag[String(i.path.at(-1) ?? '_')] ??= i.message;
  return result.data;
}

/** 分块转 base64，避免大文件展开参数溢出调用栈 */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(chunks.join(''));
}

// --- 页签 1：文件上传 ---
const fileInput = ref<HTMLInputElement | null>(null);
const selectedFile = ref<File | null>(null);
const uploadForm = reactive({
  domain: '',
  kind: 'handbook' as UploadKind,
  publication: '',
  slots: [] as string[],
  title: '',
  authorOrPublisher: '',
  edition: '',
  url: '',
});
const uploadErrors = reactive<Record<string, string>>({});
const uploadNotice = ref<{ type: 'success' | 'error'; title: string } | null>(null);
const uploading = ref(false);

const uploadDomains = computed(() => (uploadForm.kind === 'patent' ? concreteDomains.value : allDomains.value));
watch(() => uploadForm.kind, (k) => {
  if (k === 'patent' && uploadForm.domain === 'common') uploadForm.domain = '';
  uploadForm.slots = [];
  delete uploadErrors.publication;
  delete uploadErrors.title;
  delete uploadErrors.authorOrPublisher;
  delete uploadErrors.edition;
});
watch(() => uploadForm.domain, () => { uploadForm.slots = []; });

function pickFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0] ?? null;
  selectedFile.value = file;
  uploadNotice.value = null;
  delete uploadErrors.fileName;
  if (!file) return;
  if (!formatFromName(file.name)) {
    uploadErrors.fileName = '不支持这种文件格式，只支持 PDF、HTML 和 TXT';
  } else if (file.size === 0) {
    uploadErrors.fileName = '文件内容为空';
  } else if (file.size > UPLOAD_MAX_BYTES) {
    uploadErrors.fileName = `文件超过 ${Math.round(UPLOAD_MAX_BYTES / 1024 / 1024)} MB 上限`;
  }
}

async function submitUpload() {
  if (uploading.value) return;
  uploading.value = true;
  uploadNotice.value = null;
  try {
    const file = selectedFile.value;
    if (file && file.size > UPLOAD_MAX_BYTES) {
      uploadErrors.fileName = `文件超过 ${Math.round(UPLOAD_MAX_BYTES / 1024 / 1024)} MB 上限`;
      return;
    }
    const contentBase64 = file && file.size > 0 && formatFromName(file.name) ? await fileToBase64(file) : undefined;
    const payload = checkSchema(
      UploadCreate,
      {
        domain: uploadForm.domain,
        kind: uploadForm.kind,
        fileName: file?.name,
        contentBase64,
        publication: uploadForm.kind === 'patent' ? uploadForm.publication : undefined,
        slots: uploadForm.kind === 'patent' ? uploadForm.slots : [],
        title: uploadForm.kind === 'patent' ? undefined : uploadForm.title,
        authorOrPublisher: uploadForm.kind === 'patent' ? undefined : uploadForm.authorOrPublisher,
        edition: uploadForm.kind === 'patent' ? undefined : uploadForm.edition,
        url: uploadForm.url || undefined,
      },
      uploadErrors,
    );
    if (!payload) return;
    const res = await saveApi<Api['uploadCreated']>('POST', 'uploads', payload);
    if (res.jobId) {
      await router.push(`/jobs/${res.jobId}`);
      return;
    }
    uploadNotice.value = { type: 'success', title: `已保存，来源编号：${res.upload.refId}` };
    selectedFile.value = null;
    if (fileInput.value) fileInput.value.value = '';
    uploadForm.title = '';
    uploadForm.authorOrPublisher = '';
    uploadForm.edition = '';
    uploadForm.url = '';
    await reloadUploads();
  } catch (e) {
    uploadNotice.value = { type: 'error', title: (e as Error).message };
  } finally {
    uploading.value = false;
  }
}

/** 还没有处理，也没有任务在做的；任务关闭后可以重新开始 */
const waiting = (row: UploadRow) => isDocumentKind(row.kind) && !row.processedAt && (!row.jobState || row.jobState === 'closed');
const starting = ref(false);
async function start(row: UploadRow) {
  if (starting.value) return;
  starting.value = true;
  uploadNotice.value = null;
  try {
    const { jobId } = await saveApi<Api['uploadProcessed']>('POST', `uploads/${row.id}/process`, {});
    await router.push(`/jobs/${jobId}`);
  } catch (e) {
    uploadNotice.value = { type: 'error', title: (e as Error).message };
    await reloadUploads();
  } finally {
    starting.value = false;
  }
}

const sourceMeta = (row: UploadRow) => [row.title, row.authorOrPublisher, row.edition].filter(Boolean).join('，');

// --- 页签 2：专利号清单 ---
const listFileInput = ref<HTMLInputElement | null>(null);
const listForm = reactive({ domain: '', slots: [] as string[], numbers: '', query: '' });
const listErrors = reactive<Record<string, string>>({});
const listNotice = ref<{ type: 'success' | 'error'; title: string } | null>(null);
const importing = ref(false);

watch(() => listForm.domain, () => { listForm.slots = []; });

async function pickListFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  listNotice.value = null;
  delete listErrors.numbers;
  if (!file) return;
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.csv') && !lower.endsWith('.txt')) {
    listErrors.numbers = '清单文件只支持 CSV 和 TXT';
    input.value = '';
    return;
  }
  const text = (await file.text()).trim();
  if (!text) {
    listErrors.numbers = '清单文件为空';
    input.value = '';
    return;
  }
  listForm.numbers = listForm.numbers.trim() ? `${listForm.numbers.trim()}\n${text}` : text;
  input.value = '';
}

async function submitList() {
  if (importing.value) return;
  listNotice.value = null;
  const payload = checkSchema(PatentListImport, listForm, listErrors);
  if (!payload) return;
  importing.value = true;
  try {
    const res = await saveApi<Api['patentListImported']>('POST', 'uploads/patent-list', payload);
    if (res.jobs.length === 1) await router.push(`/jobs/${res.jobs[0]!.id}`);
    else await router.push('/jobs');
  } catch (e) {
    listNotice.value = { type: 'error', title: (e as Error).message };
  } finally {
    importing.value = false;
  }
}

// --- 页签 3：手工录入 ---
const manualForm = reactive({
  domain: '',
  kind: 'mechanism' as (typeof MANUAL_KNOWLEDGE_KINDS)[number],
  slot: '',
  statement: '',
  conditions: '',
  requiredMeasure: '',
  severity: '' as '' | (typeof SEVERITIES)[number],
  valueText: '',
  unit: '',
  metric: '',
  sourceRef: '',
  sourceAnchor: '',
});
const manualErrors = reactive<Record<string, string>>({});
const manualNotice = ref<{ type: 'success' | 'error'; title: string } | null>(null);
const savingManual = ref(false);

const manualDomains = computed(() => (manualForm.kind === 'failure_mode' ? concreteDomains.value : allDomains.value));
watch(() => manualForm.kind, (k) => {
  if (k === 'failure_mode' && manualForm.domain === 'common') manualForm.domain = '';
  if (k !== 'failure_mode') {
    manualForm.requiredMeasure = '';
    manualForm.severity = '';
  }
  delete manualErrors.slot;
  delete manualErrors.requiredMeasure;
});
watch(() => manualForm.domain, () => { manualForm.slot = ''; });

interface SourceOption { value: string; label: string }
const sourceOptions = computed<SourceOption[]>(() => {
  const s = manualSources.value;
  if (!s) return [];
  return [
    ...s.references.map((r) => ({ value: r.refId, label: `${r.refId}  ${r.title}` })),
    ...s.patents.map((p) => ({ value: p.docId, label: `${p.docId}（${p.publication}） ${p.title}` })),
  ];
});

function querySources(query: string, cb: (list: SourceOption[]) => void) {
  const q = query.trim().toLowerCase();
  const list = q ? sourceOptions.value.filter((o) => o.label.toLowerCase().includes(q)) : sourceOptions.value;
  cb(list.slice(0, 30));
}

async function submitManual() {
  if (savingManual.value) return;
  manualNotice.value = null;
  const rawValue = manualForm.valueText.trim();
  const parsedValue = rawValue === '' ? undefined : Number(rawValue);
  const badNumber = parsedValue !== undefined && !Number.isFinite(parsedValue);
  const payload = checkSchema(
    ManualKnowledgeCreate,
    {
      domain: manualForm.domain,
      kind: manualForm.kind,
      slot: manualForm.slot || undefined,
      statement: manualForm.statement,
      conditions: manualForm.conditions,
      requiredMeasure: manualForm.kind === 'failure_mode' ? manualForm.requiredMeasure : undefined,
      severity: manualForm.kind === 'failure_mode' ? (manualForm.severity || null) : undefined,
      value: badNumber ? undefined : parsedValue,
      unit: manualForm.unit || undefined,
      metric: manualForm.metric || undefined,
      sourceRef: manualForm.sourceRef,
      sourceAnchor: manualForm.sourceAnchor || undefined,
    },
    manualErrors,
  );
  if (badNumber) manualErrors.value = '数值须为有效数字';
  if (!payload || badNumber) return;
  savingManual.value = true;
  try {
    const res = await saveApi<Api['manualKnowledgeCreated']>('POST', 'knowledge/manual', payload);
    await reloadSources();
    await router.push(`/knowledge/${res.kind}`);
  } catch (e) {
    manualNotice.value = { type: 'error', title: (e as Error).message };
  } finally {
    savingManual.value = false;
  }
}
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink class="status-tab" :class="{ active: tab === 'file' }" to="/upload/file">文件</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'list' }" to="/upload/list">专利号清单</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'manual' }" to="/upload/manual">手工录入</RouterLink>
    </div>

    <template v-if="tab === 'file'">
      <ElAlert v-if="uploadNotice" :type="uploadNotice.type" :title="uploadNotice.title" :role="uploadNotice.type === 'error' ? 'alert' : 'status'" @close="uploadNotice = null" />
      <section class="content-panel">
        <ElForm label-position="top" class="form-body" @submit.prevent="submitUpload">
          <div class="form-grid">
            <ElFormItem label="品类" :error="uploadErrors.domain">
              <ElSelect v-model="uploadForm.domain" placeholder="请选择" aria-label="品类">
                <ElOption v-for="d in uploadDomains" :key="d.id" :value="d.id" :label="d.name" />
              </ElSelect>
            </ElFormItem>
            <ElFormItem label="类型" :error="uploadErrors.kind">
              <ElSelect v-model="uploadForm.kind" aria-label="类型">
                <ElOption v-for="k in UPLOAD_KINDS" :key="k" :value="k" :label="UPLOAD_KIND_NAME[k]" />
              </ElSelect>
            </ElFormItem>
          </div>
          <ElFormItem :label="uploadForm.kind === 'product_literature' ? '文件（PDF、HTML、TXT；只登记链接可不选）' : '文件（PDF、HTML、TXT）'" :error="uploadErrors.fileName">
            <input ref="fileInput" type="file" accept=".pdf,.html,.htm,.txt" class="file-input" aria-label="选择文件" @change="pickFile" />
          </ElFormItem>
          <div v-if="uploadForm.kind === 'patent'" class="form-grid">
            <ElFormItem label="专利号" :error="uploadErrors.publication">
              <ElInput v-model="uploadForm.publication" placeholder="例如 US1234567B2" />
            </ElFormItem>
            <ElFormItem label="部位（不选由模型自动标注）" :error="uploadErrors.slots">
              <ElSelect v-model="uploadForm.slots" multiple clearable placeholder="不指定" :disabled="!uploadForm.domain" aria-label="部位">
                <ElOption v-for="s in slotsOf(uploadForm.domain)" :key="s.id" :value="s.id" :label="s.name" />
              </ElSelect>
            </ElFormItem>
          </div>
          <div v-else class="form-grid">
            <ElFormItem label="标题" :error="uploadErrors.title">
              <ElInput v-model="uploadForm.title" />
            </ElFormItem>
            <ElFormItem label="作者或出版方" :error="uploadErrors.authorOrPublisher">
              <ElInput v-model="uploadForm.authorOrPublisher" />
            </ElFormItem>
            <ElFormItem label="版次或年份" :error="uploadErrors.edition">
              <ElInput v-model="uploadForm.edition" />
            </ElFormItem>
          </div>
          <ElFormItem label="来源链接" :error="uploadErrors.url">
            <ElInput v-model="uploadForm.url" placeholder="https://" />
          </ElFormItem>
          <div>
            <ElButton type="primary" native-type="submit" :loading="uploading">{{ uploadForm.kind === 'product_literature' ? '上传并保存' : '上传并处理' }}</ElButton>
          </div>
        </ElForm>
      </section>

      <PageState v-if="uploadsError || !uploads" :loading="uploadsLoading" :error="uploadsError" @retry="reloadUploads" />
      <section v-else class="content-panel content-panel--flush">
        <ElTable :data="uploads" row-key="id" class="data-table" empty-text="还没有上传文件">
          <ElTableColumn label="文件" min-width="200">
            <template #default="{ row }: { row: UploadRow }">
              <div class="stack-cell">
                <span>{{ row.fileName ?? row.title }}</span>
                <a v-if="row.url" :href="row.url" target="_blank" rel="noopener noreferrer" class="muted mono">{{ row.url }}</a>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="编号" width="140">
            <template #default="{ row }: { row: UploadRow }"><span class="mono">{{ row.refId ?? row.publication ?? '' }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="品类" width="130">
            <template #default="{ row }: { row: UploadRow }">{{ domainName(row.domainId) }}</template>
          </ElTableColumn>
          <ElTableColumn label="类型" width="100">
            <template #default="{ row }: { row: UploadRow }">{{ UPLOAD_KIND_NAME[row.kind] }}</template>
          </ElTableColumn>
          <ElTableColumn label="来源" min-width="200">
            <template #default="{ row }: { row: UploadRow }">{{ sourceMeta(row) }}</template>
          </ElTableColumn>
          <ElTableColumn label="上传时间" width="150">
            <template #default="{ row }: { row: UploadRow }"><span class="tabular">{{ timeText(row.uploadedAt) }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="处理" width="120" fixed="right">
            <template #default="{ row }: { row: UploadRow }">
              <button v-if="waiting(row)" class="text-link" :disabled="starting" :aria-label="`开始处理 ${row.refId}`" @click="start(row)">开始处理</button>
              <RouterLink v-else-if="row.jobId && row.jobState" :to="`/jobs/${row.jobId}`">
                <StatusTag :tone="JOB_TONE[row.jobState]">{{ JOB_STATE[row.jobState] }}</StatusTag>
              </RouterLink>
              <StatusTag v-else tone="success">已保存</StatusTag>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
    </template>

    <template v-else-if="tab === 'list'">
      <ElAlert v-if="sources && !enabledSources.length" type="warning" :closable="false" title="没有启用的数据源，请先在“数据源”页启用" />
      <ElAlert v-if="listNotice" :type="listNotice.type" :title="listNotice.title" :role="listNotice.type === 'error' ? 'alert' : 'status'" @close="listNotice = null" />
      <section class="content-panel">
        <ElForm label-position="top" class="form-body" @submit.prevent="submitList">
          <div class="form-grid">
            <ElFormItem label="品类" :error="listErrors.domain">
              <ElSelect v-model="listForm.domain" placeholder="请选择" aria-label="品类">
                <ElOption v-for="d in concreteDomains" :key="d.id" :value="d.id" :label="d.name" />
              </ElSelect>
            </ElFormItem>
            <ElFormItem label="部位（不选由模型自动标注）" :error="listErrors.slots">
              <ElSelect v-model="listForm.slots" multiple clearable placeholder="不指定" :disabled="!listForm.domain" aria-label="部位">
                <ElOption v-for="s in slotsOf(listForm.domain)" :key="s.id" :value="s.id" :label="s.name" />
              </ElSelect>
            </ElFormItem>
          </div>
          <ElFormItem label="每行一个专利号" :error="listErrors.numbers">
            <ElInput v-model="listForm.numbers" type="textarea" :rows="6" placeholder="US1234567B2" />
          </ElFormItem>
          <ElFormItem label="或选择清单文件（CSV、TXT）">
            <input ref="listFileInput" type="file" accept=".csv,.txt" class="file-input" aria-label="选择清单文件" @change="pickListFile" />
          </ElFormItem>
          <div class="form-grid">
            <ElFormItem label="清单来自哪个检索" :error="listErrors.query">
              <ElInput v-model="listForm.query" placeholder="数据库与检索式" />
            </ElFormItem>
            <ElFormItem label="抓取数据源">
              <ElInput :model-value="enabledSources.map((s) => s.name).join('、') || '无'" disabled />
            </ElFormItem>
          </div>
          <div>
            <ElButton type="primary" native-type="submit" :loading="importing" :disabled="Boolean(sources && !enabledSources.length)">开始抓取</ElButton>
          </div>
        </ElForm>
      </section>
    </template>

    <template v-else>
      <ElAlert v-if="manualNotice" :type="manualNotice.type" :title="manualNotice.title" :role="manualNotice.type === 'error' ? 'alert' : 'status'" @close="manualNotice = null" />
      <section class="content-panel">
        <ElForm label-position="top" class="form-body" @submit.prevent="submitManual">
          <div class="form-grid">
            <ElFormItem label="品类" :error="manualErrors.domain">
              <ElSelect v-model="manualForm.domain" placeholder="请选择" aria-label="品类">
                <ElOption v-for="d in manualDomains" :key="d.id" :value="d.id" :label="d.name" />
              </ElSelect>
            </ElFormItem>
            <ElFormItem label="类型" :error="manualErrors.kind">
              <ElSelect v-model="manualForm.kind" aria-label="类型">
                <ElOption v-for="k in MANUAL_KNOWLEDGE_KINDS" :key="k" :value="k" :label="KNOWLEDGE_KIND[k]" />
              </ElSelect>
            </ElFormItem>
            <ElFormItem :label="manualForm.kind === 'failure_mode' ? '部位' : '部位（可选）'" :error="manualErrors.slot">
              <ElSelect v-model="manualForm.slot" clearable :placeholder="manualForm.kind === 'failure_mode' ? '请选择' : '不限'" :disabled="!manualForm.domain || manualForm.domain === 'common'" aria-label="部位">
                <ElOption v-for="s in slotsOf(manualForm.domain)" :key="s.id" :value="s.id" :label="s.name" />
              </ElSelect>
            </ElFormItem>
          </div>
          <ElFormItem label="结论" :error="manualErrors.statement">
            <ElInput v-model="manualForm.statement" type="textarea" :rows="3" />
          </ElFormItem>
          <ElFormItem label="适用条件" :error="manualErrors.conditions">
            <ElInput v-model="manualForm.conditions" />
          </ElFormItem>
          <div v-if="manualForm.kind === 'failure_mode'" class="form-grid">
            <ElFormItem label="对应措施" :error="manualErrors.requiredMeasure">
              <ElInput v-model="manualForm.requiredMeasure" />
            </ElFormItem>
            <ElFormItem label="严重度" :error="manualErrors.severity">
              <ElSelect v-model="manualForm.severity" clearable placeholder="未核对" aria-label="严重度">
                <ElOption v-for="s in SEVERITIES" :key="s" :value="s" :label="s" />
              </ElSelect>
            </ElFormItem>
          </div>
          <div class="form-grid">
            <ElFormItem label="数值" :error="manualErrors.value">
              <ElInput v-model="manualForm.valueText" inputmode="decimal" />
            </ElFormItem>
            <ElFormItem label="单位" :error="manualErrors.unit">
              <ElSelect v-model="manualForm.unit" filterable clearable placeholder="请选择" aria-label="单位">
                <ElOption v-for="u in UNITS" :key="u" :value="u" :label="u === '1' ? '1（无量纲）' : u" />
              </ElSelect>
            </ElFormItem>
            <ElFormItem label="指标（有数值时填写）" :error="manualErrors.metric">
              <ElInput v-model="manualForm.metric" />
            </ElFormItem>
          </div>
          <div class="form-grid">
            <ElFormItem label="来源编号" :error="manualErrors.sourceRef">
              <ElAutocomplete v-model="manualForm.sourceRef" :fetch-suggestions="querySources" placeholder="专利编号或已上传文件编号" class="full">
                <template #default="{ item }">{{ item.label }}</template>
              </ElAutocomplete>
            </ElFormItem>
            <ElFormItem label="权利要求号或页码（专利说明书可不填）" :error="manualErrors.sourceAnchor">
              <ElInput v-model="manualForm.sourceAnchor" />
            </ElFormItem>
          </div>
          <div>
            <ElButton type="primary" native-type="submit" :loading="savingManual">保存</ElButton>
          </div>
        </ElForm>
      </section>
    </template>
  </div>
</template>

<style scoped>
.form-body { display: grid; gap: 4px; max-width: 820px; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0 16px; }
.file-input { width: 100%; padding: 6px 10px; border: 1px solid var(--color-border-strong); border-radius: var(--radius-button); background: var(--color-bg-base); }
.full { width: 100%; }
</style>
