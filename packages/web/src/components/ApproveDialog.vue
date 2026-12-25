<script setup lang="ts">
import { SEVERITIES, type Severity } from '@mech-design/shared/upload';
import { ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import StatusTag from './StatusTag.vue';

const props = defineProps<{ item: Api['structure']['structure']; correction: Api['approvals'][string]['correction'] }>();
defineEmits<{ close: [] }>();

/** 审定的是待发布的更正之后的内容；打开后不再变，免得看的和保存的不是同一份 */
const { item, correction } = props;
const shown = { statement: correction?.statement ?? item.statement, conditions: correction?.conditions ?? item.conditions, version: correction?.hash ?? item.contentHash };
const rated = item.kind === 'failure_mode';
const severity = ref<Severity | null>(SEVERITIES.find((s) => s === item.severity) ?? null);
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const error = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  error.value = rated && !severity.value ? '请选择严重度' : '';
  if (error.value) return;
  saving.value = true;
  try {
    await saveApi('PUT', `knowledge/${encodeURIComponent(item.recordId)}/approval`, { version: shown.version, ...(rated ? { severity: severity.value } : {}) });
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="审定" append-to-body width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="gap" />
      <div class="gap content">
        <p><StatusTag v-if="correction" tone="info" class="flag">已更正，待发布</StatusTag>{{ shown.statement }}<b v-if="item.value !== null" class="value tabular">{{ item.value }} {{ item.unit === '1' ? '' : item.unit }}</b></p>
        <p v-if="item.requiredMeasure">{{ item.requiredMeasure }}</p>
        <p class="muted">{{ shown.conditions }}</p>
      </div>
      <ElFormItem v-if="rated" label="严重度" :error="error"><ElRadioGroup v-model="severity" @change="error = ''"><ElRadio v-for="s in SEVERITIES" :key="s" :value="s">{{ s }}</ElRadio></ElRadioGroup></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">审定</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.gap { margin-bottom: var(--spacing-card); white-space: pre-line; overflow-wrap: anywhere; }
.content { display: grid; gap: 6px; }
.flag { margin-right: 10px; }
.value { margin-left: 10px; font-weight: 400; }
.actions { display: flex; justify-content: flex-end; }
</style>
