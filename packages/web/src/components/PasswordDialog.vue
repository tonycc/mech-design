<script setup lang="ts">
import { PasswordChange, PasswordReset } from '@mech-design/shared/account';
import { ElMessage } from 'element-plus';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';

/** 不指明账号时改自己的密码 */
const props = defineProps<{ account?: Api['accounts'][number] }>();
defineEmits<{ close: [] }>();

const form = reactive({ current: '', password: '' });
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
  const checked = props.account ? PasswordReset.safeParse({ password: form.password }) : PasswordChange.safeParse(form);
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[String(i.path[0])] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi('PUT', props.account ? `accounts/${props.account.id}/password` : 'session/password', checked.data);
    visible.value = false;
    ElMessage.success('密码已修改');
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="account ? `重设 ${account.displayName} 的密码` : '修改密码'" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem v-if="!account" label="当前密码" :error="errors.current"><ElInput v-model="form.current" type="password" autocomplete="current-password" show-password /></ElFormItem>
      <ElFormItem label="新密码" :error="errors.password"><ElInput v-model="form.password" type="password" autocomplete="new-password" show-password /></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; }
</style>
