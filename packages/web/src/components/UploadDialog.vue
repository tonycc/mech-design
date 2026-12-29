<script setup lang="ts">
import {
  formatFromName, UPLOAD_KIND_NAME, UPLOAD_KINDS, UPLOAD_MAX_BYTES, UploadCreate, type UploadKind,
} from '@mech-design/shared/upload';
import { computed, reactive, ref, watch } from 'vue';
import { checkSchema } from '../lib/forms.ts';
import { type Api, saveApi } from '../lib/api.ts';
import { fileToBase64 } from '../lib/base64.ts';
import { allDomains, concreteDomains, slotsOf } from '../lib/state.ts';

const emit = defineEmits<{ close: []; saved: [message: string] }>();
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
const saving = ref(false);
const visible = ref(true);
const failure = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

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
  failure.value = '';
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
  if (saving.value) return;
  saving.value = true;
  failure.value = '';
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
    emit('saved', res.jobId ? '已上传，开始处理' : `已保存，来源编号：${res.upload.refId}`);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="上传文件" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="submitUpload">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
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
        <input type="file" accept=".pdf,.html,.htm,.txt" class="file-input" aria-label="选择文件" @change="pickFile" />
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
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">{{ uploadForm.kind === 'product_literature' ? '上传并保存' : '上传并处理' }}</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0 16px; }
.file-input { width: 100%; padding: 6px 10px; border: 1px solid var(--color-border-strong); border-radius: var(--radius-button); background: var(--color-bg-base); }
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.actions { display: flex; justify-content: flex-end; }
.full { width: 100%; }
</style>
