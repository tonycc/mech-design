<script setup lang="ts">
import { PatentListImport } from '@mech-design/shared/upload';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { checkSchema } from '../lib/forms.ts';

const emit = defineEmits<{ close: []; saved: [message: string] }>();
const listForm = reactive({ numbers: '' });
const listErrors = reactive<Record<string, string>>({});
const saving = ref(false);
const visible = ref(true);
const failure = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function pickListFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  failure.value = '';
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
  if (saving.value) return;
  failure.value = '';
  const payload = checkSchema(PatentListImport, listForm, listErrors);
  if (!payload) return;
  saving.value = true;
  try {
    const res = await saveApi<Api['patentListImported']>('POST', 'uploads/patent-list', payload);
    emit('saved', `已排队 ${res.jobs.length} 件`);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="抓取专利" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="submitList">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="每行一个专利号" :error="listErrors.numbers">
        <ElInput v-model="listForm.numbers" type="textarea" :rows="6" placeholder="US1234567B2" />
      </ElFormItem>
      <ElFormItem label="或选择清单文件（CSV、TXT）">
        <input type="file" accept=".csv,.txt" class="file-input" aria-label="选择清单文件" @change="pickListFile" />
      </ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">开始抓取</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.file-input { width: 100%; padding: 6px 10px; border: 1px solid var(--color-border-strong); border-radius: var(--radius-button); background: var(--color-bg-base); }
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.actions { display: flex; justify-content: flex-end; }
</style>
