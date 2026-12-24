<script setup lang="ts">
import { DataSourceSettings, SOURCE_STATES } from '@mech-design/shared/data-source';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { SOURCE_STATE } from '../lib/labels.ts';

const props = defineProps<{ source: Api['dataSources'][number] }>();
defineEmits<{ close: [] }>();

const { id, revision, intervalSeconds, retries, state } = props.source;
const form = reactive({ intervalSeconds, retries, state });
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<Record<string, string>>({});

/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  errors.value = {};
  const checked = DataSourceSettings.safeParse(form);
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[String(i.path[0])] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi('PUT', `data-sources/${id}`, { revision, settings: checked.data });
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="source.name" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <div class="pair">
        <ElFormItem label="每件间隔（秒）" :error="errors.intervalSeconds"><ElInputNumber v-model="form.intervalSeconds" :controls="false" /></ElFormItem>
        <ElFormItem label="重试次数" :error="errors.retries"><ElInputNumber v-model="form.retries" :controls="false" /></ElFormItem>
      </div>
      <ElFormItem label="状态" :error="errors.state">
        <ElRadioGroup v-model="form.state"><ElRadio v-for="x in SOURCE_STATES" :key="x" :value="x">{{ SOURCE_STATE[x] }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--spacing-card); }
.pair .el-input-number { width: 100%; }
.pair :deep(.el-input-number .el-input__inner) { text-align: left; }
.actions { display: flex; justify-content: flex-end; }
</style>
