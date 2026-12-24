<script setup lang="ts">
import { SCHEDULE_NAME, ScheduleUpdate } from '@mech-design/shared/job';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';

const props = defineProps<{ schedule: Api['schedules'][number] }>();
defineEmits<{ close: [] }>();

const { kind, revision, days, enabled } = props.schedule;
const form = reactive({ days, enabled });
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const daysError = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = daysError.value = '';
  const checked = ScheduleUpdate.safeParse({ revision, settings: form });
  if (!checked.success) {
    daysError.value = checked.error.issues[0]!.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi('PUT', `schedules/${kind}`, checked.data);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="SCHEDULE_NAME[kind]" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="间隔（天）" :error="daysError"><ElInputNumber v-model="form.days" :controls="false" class="days" /></ElFormItem>
      <ElFormItem label="状态"><ElRadioGroup v-model="form.enabled"><ElRadio :value="true">启用</ElRadio><ElRadio :value="false">停用</ElRadio></ElRadioGroup></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); }
.days { width: 100%; }
.days :deep(.el-input__inner) { text-align: left; }
.actions { display: flex; justify-content: flex-end; }
</style>
