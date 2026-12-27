<script setup lang="ts">
import { MODEL_API_NAME, MODEL_APIS, ModelCreate, ModelSource, ModelTrial } from '@mech-design/shared/model';
import { computed, reactive, ref, watch } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';

/** 没有 model 时为新增。oneStep 时只有一个按钮，测试通过就保存 */
const props = defineProps<{ model: Api['models']['models'][number] | null; oneStep?: boolean }>();
const emit = defineEmits<{ saved: []; saving: [boolean] }>();
defineSlots<{ cancel?: (props: { saving: boolean }) => unknown }>();

const old = props.model;
const form = reactive({ name: old?.name ?? '', api: old?.api ?? 'openai', url: old?.url ?? '', model: old?.model ?? '' });
const key = ref('');
const saving = ref(false);
const failure = ref('');
const errors = ref<Record<string, string>>({});
/** 末尾的斜杠不算改动，保存时会去掉 */
const where = () => JSON.stringify([form.api, form.url.trim().replace(/\/+$/, '')]);
const home = old && where();
const kept = computed(() => (old?.key === 'saved' && home === where() ? '已保存，不修改请留空' : ''));

watch(saving, (now) => emit('saving', now));

/** 模型从对方的列表里选；影响调用的改动，测试通过才能保存 */
const listed = ref<Api['modelIds'] & { from: string } | null>(null);
/** 正在按哪些设置读取和测试；设置变了可以马上重来，旧的结果不用 */
const listing = ref('');
const testing = ref('');
let listRun = 0;
let testRun = 0;
const passed = ref('');
const place = () => JSON.stringify([where(), key.value.trim()]);
const trial = () => JSON.stringify([place(), form.model]);
const tested = computed(() => passed.value === trial());
const before = old && trial();
const ready = computed(() => tested.value || before === trial());

// 换了接口或地址，原来选的模型不一定还有；改回来的恢复
watch(where, (now) => { form.model = old && now === home ? old.model : ''; });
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
  if (!open || listing.value === from || listed.value?.from === from) return;
  const body = check(ModelSource, source());
  if (!body) return;
  const run = ++listRun;
  listing.value = from;
  try {
    const found = await saveApi<Api['modelIds']>('POST', 'model-ids', body);
    if (run === listRun && from === place()) listed.value = { ...found, from };
  } catch (e) {
    if (run === listRun && from === place()) errors.value = { model: (e as Error).message };
  } finally {
    if (run === listRun) listing.value = '';
  }
}

async function test() {
  const tried = trial();
  if (testing.value === tried) return;
  failure.value = '';
  const body = check(ModelTrial, { ...source(), model: form.model });
  if (!body) return;
  const run = ++testRun;
  testing.value = tried;
  passed.value = '';
  try {
    await saveApi('POST', 'model-trials', body);
    if (run === testRun) passed.value = tried;
  } catch (e) {
    if (run === testRun && tried === trial()) failure.value = (e as Error).message;
  } finally {
    if (run === testRun) testing.value = '';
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
    emit('saved');
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

async function testAndSave() {
  if (saving.value || testing.value) return;
  if (!check(ModelCreate, { settings: form, ...typed() })) return;
  if (!ready.value) await test();
  if (ready.value) await save();
}
</script>

<template>
  <ElForm label-position="top" @submit.prevent="oneStep ? testAndSave() : save()">
    <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="notice" />
    <ElFormItem label="名称" :error="errors.name"><ElInput v-model="form.name" /></ElFormItem>
    <ElFormItem label="接口" :error="errors.api">
      <ElRadioGroup v-model="form.api"><ElRadio v-for="x in MODEL_APIS" :key="x" :value="x">{{ MODEL_API_NAME[x] }}</ElRadio></ElRadioGroup>
    </ElFormItem>
    <ElFormItem label="地址" :error="errors.url"><ElInput v-model="form.url" placeholder="https://" /></ElFormItem>
    <ElFormItem label="密钥" :error="errors.key"><ElInput v-model="key" type="password" autocomplete="new-password" :placeholder="kept" /></ElFormItem>
    <ElFormItem label="模型" :error="errors.model">
      <ElSelect v-model="form.model" filterable placeholder="请选择" :loading="listing === place()" loading-text="正在读取" :no-data-text="errors.model || '没有读到模型'" @visible-change="list">
        <ElOption v-for="x in listed?.ids" :key="x" :value="x" :label="x" />
        <template v-if="listed?.partial" #footer>对方的列表没有取全，可能缺少部分模型</template>
      </ElSelect>
    </ElFormItem>
    <ElAlert v-if="tested" type="success" :closable="false" title="测试通过" role="status" class="notice" />
    <div class="actions" :class="{ lead: oneStep }">
      <slot name="cancel" :saving="saving" />
      <ElButton v-if="!oneStep" :loading="testing === trial()" :disabled="saving" @click="test">测试</ElButton>
      <ElButton type="primary" native-type="submit" :disabled="!oneStep && !ready" :loading="saving || (oneStep && testing === trial())">{{ oneStep ? '测试并继续' : '保存' }}</ElButton>
    </div>
  </ElForm>
</template>

<style scoped>
.notice { margin-bottom: var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; }
/* 首次配置里和其他步骤一样靠左，主按钮在前 */
.lead { flex-direction: row-reverse; margin-top: 28px; gap: 12px; }
.lead :deep(.el-button) { min-height: 40px; margin: 0; padding: 12px 19px; }
</style>
