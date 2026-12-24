<script setup lang="ts">
import { MODEL_API_NAME, MODEL_APIS, ModelKey, ModelSettings } from '@mech-design/shared/model';
import { computed, reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';

/** 没有 model 时为新增 */
const props = defineProps<{ model: Api['models']['models'][number] | null }>();
defineEmits<{ close: [] }>();

const old = props.model;
const form = reactive({ name: old?.name ?? '', api: old?.api ?? 'openai', url: old?.url ?? '', model: old?.model ?? '' });
const key = ref('');
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<Record<string, string>>({});
const kept = computed(() => (old?.key === 'saved' && old.api === form.api && old.url === form.url ? '已保存，不修改请留空' : ''));

/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  errors.value = {};
  const settings = ModelSettings.safeParse(form);
  for (const i of settings.error?.issues ?? []) errors.value[String(i.path[0])] ??= i.message;
  const typed = key.value.trim() ? ModelKey.safeParse(key.value) : null;
  if (typed?.error) errors.value.key = typed.error.issues[0]!.message;
  if (!settings.success || typed?.error) return;
  saving.value = true;
  try {
    const body = { settings: settings.data, ...(typed ? { key: typed.data } : {}) };
    if (old) await saveApi('PUT', `models/${old.id}`, { ...body, revision: old.revision });
    else await saveApi('POST', 'models', body);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="old ? '修改大模型' : '新增大模型'" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="名称" :error="errors.name"><ElInput v-model="form.name" /></ElFormItem>
      <ElFormItem label="接口" :error="errors.api">
        <ElRadioGroup v-model="form.api"><ElRadio v-for="x in MODEL_APIS" :key="x" :value="x">{{ MODEL_API_NAME[x] }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <ElFormItem label="地址" :error="errors.url"><ElInput v-model="form.url" placeholder="https://" /></ElFormItem>
      <ElFormItem label="模型" :error="errors.model"><ElInput v-model="form.model" /></ElFormItem>
      <ElFormItem label="密钥" :error="errors.key"><ElInput v-model="key" type="password" autocomplete="new-password" :placeholder="kept" /></ElFormItem>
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
