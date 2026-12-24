<script setup lang="ts">
import { AccountCreate, ROLE_NAME, ROLES, type Role } from '@mech-design/shared/account';
import { reactive, ref } from 'vue';
import { saveApi } from '../lib/api.ts';

defineEmits<{ close: [] }>();

const form = reactive({ username: '', displayName: '', role: 'engineer' as Role, password: '' });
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
  const checked = AccountCreate.safeParse(form);
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[String(i.path[0])] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi('POST', 'accounts', checked.data);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="新增账号" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="姓名" :error="errors.displayName"><ElInput v-model="form.displayName" maxlength="50" autocomplete="off" /></ElFormItem>
      <ElFormItem label="角色" :error="errors.role">
        <ElSelect v-model="form.role"><ElOption v-for="r in ROLES" :key="r" :value="r" :label="ROLE_NAME[r]" /></ElSelect>
      </ElFormItem>
      <ElFormItem label="账号" :error="errors.username"><ElInput v-model="form.username" maxlength="32" autocomplete="off" autocapitalize="off" /></ElFormItem>
      <ElFormItem label="密码" :error="errors.password"><ElInput v-model="form.password" type="password" autocomplete="new-password" show-password /></ElFormItem>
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
