<script setup lang="ts">
import { McpTokenCreate } from '@mech-design/shared/mcp';
import { ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import CopyBlock from './CopyBlock.vue';

defineEmits<{ close: [] }>();

const name = ref('');
const visible = ref(true);
const saving = ref(false);
const error = ref('');
const failure = ref('');
const token = ref('');
/** 保存还没有结果时不能关闭，否则看不到新令牌 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  const checked = McpTokenCreate.safeParse({ name: name.value });
  error.value = checked.error?.issues[0]?.message ?? '';
  if (!checked.success) return;
  saving.value = true;
  try {
    token.value = (await saveApi<Api['mcpTokenCreated']>('POST', 'mcp/tokens', checked.data)).token;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="新建令牌" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <template v-if="token">
      <ElAlert type="warning" :closable="false" title="只显示这一次，请马上保存" class="gap" />
      <CopyBlock :text="token" label="令牌" />
      <div class="actions"><ElButton type="primary" @click="visible = false">已保存</ElButton></div>
    </template>
    <ElForm v-else label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="gap" />
      <ElFormItem label="名称" :error="error"><ElInput v-model="name" maxlength="50" placeholder="用在哪个工具" autocomplete="off" /></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">新建</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.gap { margin-bottom: var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; margin-top: var(--spacing-card); }
</style>
