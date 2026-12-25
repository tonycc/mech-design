<script setup lang="ts">
import { SEVERITIES, type Severity } from '@mech-design/shared/upload';
import { computed, ref, shallowRef } from 'vue';
import { type Api, fetchApi, saveApi } from '../lib/api.ts';
import PageState from './PageState.vue';
import StatusTag from './StatusTag.vue';

const { recordId } = defineProps<{ recordId: string }>();
defineEmits<{ close: [] }>();

/** 只读一次：显示的和提交的是同一份，之后又变了的由服务端拒绝 */
const item = shallowRef<Api['approval'] | null>(null);
const loading = ref(false);
const unread = ref('');
const severity = ref<Severity | null>(null);
async function read() {
  loading.value = true;
  unread.value = '';
  try {
    const found = await fetchApi<Api['approval']>(`approvals/${encodeURIComponent(recordId)}`);
    severity.value = SEVERITIES.find((s) => s === found.severity) ?? null;
    item.value = found;
  } catch (e) {
    unread.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
void read();
const rated = computed(() => item.value?.kind === 'failure_mode');
const PRESENCE = [['yes', '含有'], ['no', '没有'], ['unclear', '不确定']] as const;
const structure = computed(() => PRESENCE.flatMap(([presence, name]) => {
  const terms = item.value?.structure.filter((t) => t.presence === presence).map((t) => t.name) ?? [];
  return terms.length ? [`${name}：${terms.join('、')}`] : [];
}));
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const error = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value || !item.value) return;
  failure.value = '';
  error.value = rated.value && !severity.value ? '请选择严重度' : '';
  if (error.value) return;
  saving.value = true;
  try {
    await saveApi('PUT', `knowledge/${encodeURIComponent(recordId)}/approval`, { version: item.value.version, ...(rated.value ? { severity: severity.value } : {}) });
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
    <PageState v-if="!item" :loading="loading" :error="unread" @retry="read" />
    <ElForm v-else label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="gap" />
      <div class="gap content">
        <p><StatusTag v-if="item.corrected" tone="info" class="flag">已更正，待发布</StatusTag>{{ item.statement }}<b v-if="item.value !== null" class="value tabular">{{ item.value }} {{ item.unit === '1' ? '' : item.unit }}</b></p>
        <p v-if="item.literalCheck">{{ item.literalCheck }}</p>
        <p v-if="item.requiredMeasure">{{ item.requiredMeasure }}</p>
        <p v-for="line in structure" :key="line">{{ line }}</p>
        <p v-if="item.equivalenceRisk">{{ item.equivalenceRisk }}</p>
        <p v-for="r in item.related" :key="r.id">{{ r.statement }}</p>
        <p class="muted">{{ item.conditions }}<br />{{ item.credibility }}<br />{{ item.links.map((l) => l.label).join('、') }}</p>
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
.content { display: grid; gap: 6px; white-space: normal; }
.flag { margin-right: 10px; }
.value { margin-left: 10px; font-weight: 400; }
.actions { display: flex; justify-content: flex-end; }
</style>
