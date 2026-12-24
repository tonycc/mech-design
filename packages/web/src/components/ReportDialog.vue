<script setup lang="ts">
import { ref } from 'vue';
import { saveApi } from '../lib/api.ts';

const props = defineProps<{ targetId: string; label: string }>();
const emit = defineEmits<{ saved: []; close: [] }>();

const description = ref('');
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const error = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  error.value = description.value.trim() ? '' : '请写明哪里不对';
  if (error.value) return;
  saving.value = true;
  try {
    await saveApi('POST', 'reports', { targetId: props.targetId, description: description.value });
    emit('saved');
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="报告错误" append-to-body width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="gap" />
      <p class="gap">{{ label }}</p>
      <ElFormItem label="哪里不对" :error="error"><ElInput v-model="description" type="textarea" :rows="4" maxlength="1000" /></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">提交</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.gap { margin-bottom: var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; }
</style>
