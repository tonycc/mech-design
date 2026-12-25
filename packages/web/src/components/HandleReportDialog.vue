<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { REPORT_STATUS } from '../lib/labels.ts';

const props = defineProps<{ report: Api['reportsToHandle']['reports'][number]; canCorrect: boolean }>();
defineEmits<{ close: [] }>();

const target = props.canCorrect ? props.report.target : null;
/** 已有待发布的更正时，接着它改 */
const knowledge = target?.knowledge ? { ...target.knowledge, ...target.pending } : null;
const results = [...(knowledge ? ['corrected' as const] : []), 'transferred' as const, 'rejected' as const];
const form = reactive({ result: null as (typeof results)[number] | null, statement: knowledge?.statement ?? '', conditions: knowledge?.conditions ?? '', note: '' });
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<Record<string, string>>({});
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  const { result, statement, conditions, note } = form;
  const correcting = result === 'corrected' && knowledge;
  errors.value = {
    ...(result ? {} : { result: '请选择结果' }),
    ...(note.trim() ? {} : { note: '请填写回复' }),
    ...(correcting && !statement.trim() ? { statement: '请填写结论' } : {}),
    ...(correcting && !conditions.trim() ? { conditions: '请填写适用条件' } : {}),
    ...(correcting && statement.trim() === knowledge.statement.trim() && conditions.trim() === knowledge.conditions.trim() ? { statement: '结论和适用条件都没有改动' } : {}),
  };
  if (Object.keys(errors.value).length) return;
  saving.value = true;
  try {
    if (correcting) {
      const { voided } = await saveApi<Api['corrected']>('PUT', `reports/${props.report.id}/correction`, { statement, conditions, note, contentHash: knowledge.contentHash });
      if (voided) ElMessage.warning('这条知识待发布的审定已作废，须由研发负责人重新审定');
    } else await saveApi('PUT', `reports/${props.report.id}`, { result, note });
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="处理报错" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="gap" />
      <p class="gap">{{ report.description }}</p>
      <ElAlert v-if="report.changed" type="warning" :closable="false" title="报告后内容已改过，请先核对现在的内容" class="gap" />
      <ElFormItem label="结果" :error="errors.result">
        <ElRadioGroup v-model="form.result" @change="errors = {}"><ElRadio v-for="r in results" :key="r" :value="r">{{ r === 'corrected' ? '更正' : REPORT_STATUS[r] }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <template v-if="form.result === 'corrected' && knowledge">
        <ElAlert v-if="report.target?.pending" type="info" :closable="false" title="已有待发布的更正，保存后以这次为准" class="gap" />
        <ElFormItem label="结论" :error="errors.statement"><ElInput v-model="form.statement" type="textarea" :rows="4" maxlength="2000" /></ElFormItem>
        <ElFormItem v-if="knowledge.value !== null" label="数值">{{ knowledge.value }} {{ knowledge.unit === '1' ? '' : knowledge.unit }}</ElFormItem>
        <ElFormItem label="适用条件" :error="errors.conditions"><ElInput v-model="form.conditions" type="textarea" :rows="2" maxlength="2000" /></ElFormItem>
      </template>
      <ElFormItem label="回复" :error="errors.note"><ElInput v-model="form.note" type="textarea" :rows="2" maxlength="1000" /></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.gap { margin-bottom: var(--spacing-card); white-space: pre-line; overflow-wrap: anywhere; }
.actions { display: flex; justify-content: flex-end; }
</style>
