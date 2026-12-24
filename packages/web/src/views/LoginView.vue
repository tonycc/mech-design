<script setup lang="ts">
import type { InputInstance } from 'element-plus';
import { onMounted, reactive, ref, useTemplateRef } from 'vue';
import { logIn } from '../lib/state.ts';

document.title = '登录 · 机械设计管理平台';
const form = reactive({ username: '', password: '' });
const errors = ref<Record<string, string>>({});
const failure = ref('');
const busy = ref(false);
const first = useTemplateRef<InputInstance>('first');
onMounted(() => first.value?.focus());

async function submit() {
  if (busy.value) return;
  failure.value = '';
  errors.value = {};
  if (!form.username.trim()) errors.value.username = '请填写账号';
  if (!form.password) errors.value.password = '请填写密码';
  if (Object.keys(errors.value).length) return;
  busy.value = true;
  try {
    await logIn(form.username, form.password);
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="login">
    <ElForm class="content-panel" label-position="top" @submit.prevent="submit">
      <h2>机械设计管理平台</h2>
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="账号" :error="errors.username"><ElInput ref="first" v-model="form.username" name="username" autocomplete="username" autocapitalize="off" /></ElFormItem>
      <ElFormItem label="密码" :error="errors.password"><ElInput v-model="form.password" name="password" type="password" autocomplete="current-password" show-password /></ElFormItem>
      <ElButton type="primary" native-type="submit" :loading="busy">登录</ElButton>
    </ElForm>
  </main>
</template>

<style scoped>
.login { display: grid; min-height: 100vh; padding: 14px; place-items: center; }
.content-panel { max-width: 360px; padding: 28px; }
h2 { margin: 0 0 var(--spacing-section); color: var(--color-text-heading); font-size: var(--font-size-header); font-weight: 700; }
.failure { margin-bottom: var(--spacing-card); }
.el-button { width: 100%; }
</style>
