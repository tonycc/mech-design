<script setup lang="ts">
import { ref } from 'vue';
import { saveApi } from '../lib/api.ts';
import type { Term } from '../lib/terms.ts';

const props = defineProps<{ term: Term }>();
defineEmits<{ close: [] }>();

const ids = ref<string[]>([]);
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const missing = ref('');

/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  missing.value = ids.value.length ? '' : '请选择名称';
  if (missing.value) return;
  saving.value = true;
  try {
    await saveApi('PUT', `terms/${encodeURIComponent(props.term.id)}/split`, { ids: ids.value });
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="term.name" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="不是同一个零件的名称" :error="missing">
        <ElCheckboxGroup v-model="ids" class="names" @change="missing = ''"><ElCheckbox v-for="t in term.merged" :key="t.id" :value="t.id">{{ t.name }}<span v-if="t.sources.length" class="mono">{{ t.sources.join('、') }}</span></ElCheckbox></ElCheckboxGroup>
      </ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">拆开</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.names { display: grid; }
.names .mono { margin-left: 8px; color: var(--color-text-secondary); white-space: normal; }
.actions { display: flex; justify-content: flex-end; }
</style>
