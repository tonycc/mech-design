<script setup lang="ts">
import { MODEL_API_NAME, MODEL_APIS, ModelCreate, ModelSource, ModelTrial } from '@mech-design/shared/model';
import { computed, reactive, ref, watch } from 'vue';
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

/** 模型从对方的列表里选；影响调用的改动，测试通过才能保存 */
const listed = ref<{ from: string; ids: string[] } | null>(null);
const listing = ref(false);
const testing = ref(false);
const passed = ref('');
const place = () => JSON.stringify([form.api, form.url.trim(), key.value.trim()]);
const trial = () => JSON.stringify([place(), form.model]);
const tested = computed(() => passed.value === trial());
const before = old && trial();
const ready = computed(() => tested.value || before === trial());

// 换了接口或地址，原来选的模型不一定还有
watch(() => [form.api, form.url.trim()].join(), () => { form.model = ''; });
watch(place, () => {
  listed.value = null;
  delete errors.value.model;
});
watch(trial, () => { failure.value = ''; });

interface Schema<T> { safeParse: (value: unknown) => { data?: T | undefined; error?: { issues: { path: PropertyKey[]; message: string }[] } | undefined } }
function check<T>(schema: Schema<T>, value: unknown): T | undefined {
  errors.value = {};
  const result = schema.safeParse(value);
  for (const i of result.error?.issues ?? []) errors.value[String(i.path.at(-1))] ??= i.message;
  return result.data;
}
const typed = () => (key.value.trim() ? { key: key.value } : {});
const source = () => ({ api: form.api, url: form.url, ...typed(), ...(old ? { id: old.id } : {}) });

async function list(open: boolean) {
  const from = place();
  if (!open || listing.value || listed.value?.from === from) return;
  const body = check(ModelSource, source());
  if (!body) return;
  listing.value = true;
  try {
    const ids = await saveApi<Api['modelIds']>('POST', 'model-ids', body);
    if (from === place()) listed.value = { from, ids };
  } catch (e) {
    if (from === place()) errors.value = { model: (e as Error).message };
  } finally {
    listing.value = false;
  }
}

async function test() {
  if (testing.value) return;
  failure.value = '';
  const body = check(ModelTrial, { ...source(), model: form.model });
  if (!body) return;
  const tried = trial();
  testing.value = true;
  try {
    await saveApi('POST', 'model-trials', body);
    passed.value = tried;
  } catch (e) {
    if (tried === trial()) failure.value = (e as Error).message;
  } finally {
    testing.value = false;
  }
}

async function save() {
  if (saving.value || !ready.value) return;
  failure.value = '';
  const body = check(ModelCreate, { settings: form, ...typed() });
  if (!body) return;
  saving.value = true;
  try {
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
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="notice" />
      <ElFormItem label="名称" :error="errors.name"><ElInput v-model="form.name" /></ElFormItem>
      <ElFormItem label="接口" :error="errors.api">
        <ElRadioGroup v-model="form.api"><ElRadio v-for="x in MODEL_APIS" :key="x" :value="x">{{ MODEL_API_NAME[x] }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <ElFormItem label="地址" :error="errors.url"><ElInput v-model="form.url" placeholder="https://" /></ElFormItem>
      <ElFormItem label="密钥" :error="errors.key"><ElInput v-model="key" type="password" autocomplete="new-password" :placeholder="kept" /></ElFormItem>
      <ElFormItem label="模型" :error="errors.model">
        <ElSelect v-model="form.model" filterable placeholder="请选择" :loading="listing" loading-text="正在读取" :no-data-text="errors.model || '没有读到模型'" @visible-change="list">
          <ElOption v-for="x in listed?.ids" :key="x" :value="x" :label="x" />
        </ElSelect>
      </ElFormItem>
      <ElAlert v-if="tested" type="success" :closable="false" title="测试通过" role="status" class="notice" />
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton :loading="testing" :disabled="saving" @click="test">测试</ElButton>
        <ElButton type="primary" native-type="submit" :disabled="!ready" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.notice { margin-bottom: var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; }
</style>
