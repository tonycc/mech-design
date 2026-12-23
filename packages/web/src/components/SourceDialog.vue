<script setup lang="ts">
import { DataSourceInput, SOURCE_KINDS, SOURCE_METHODS, SOURCE_STATES, SOURCE_USES } from '@mech-design/shared/data-source';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { SOURCE_KIND, SOURCE_METHOD, SOURCE_STATE, SOURCE_USE } from '../lib/labels.ts';

const props = defineProps<{ source: Api['dataSources'][number] | null }>();
defineEmits<{ close: [] }>();

const s = props.source;
const form = reactive({
  name: s?.name ?? '',
  kind: s?.kind ?? 'patent',
  region: s?.region ?? '',
  url: s?.url ?? '',
  uses: [...(s?.uses ?? [])],
  method: s?.method ?? 'by_number',
  intervalSeconds: s ? s.intervalSeconds : 5,
  retries: s ? s.retries : 3,
  keyVariable: s?.keyVariable ?? '',
  state: s?.state ?? 'to_confirm',
});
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
  const fetches = form.uses.includes('fetch');
  const checked = DataSourceInput.safeParse({
    ...form,
    intervalSeconds: fetches ? (form.intervalSeconds ?? null) : null,
    retries: fetches ? (form.retries ?? null) : null,
    keyVariable: (form.method === 'api' && form.keyVariable.trim()) || null,
  });
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[String(i.path[0])] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi(s ? 'PUT' : 'POST', s ? `data-sources/${s.id}` : 'data-sources', s ? { revision: s.revision, source: checked.data } : checked.data);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="s?.name ?? '新增数据源'" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="名称" :error="errors.name"><ElInput v-model="form.name" /></ElFormItem>
      <div class="pair">
        <ElFormItem label="内容" :error="errors.kind">
          <ElSelect v-model="form.kind"><ElOption v-for="k in SOURCE_KINDS" :key="k" :value="k" :label="SOURCE_KIND[k]" /></ElSelect>
        </ElFormItem>
        <ElFormItem label="地区" :error="errors.region"><ElInput v-model="form.region" /></ElFormItem>
      </div>
      <ElFormItem label="地址" :error="errors.url"><ElInput v-model="form.url" class="address" /></ElFormItem>
      <ElFormItem label="用途" :error="errors.uses">
        <ElCheckboxGroup v-model="form.uses"><ElCheckbox v-for="u in SOURCE_USES" :key="u" :value="u">{{ SOURCE_USE[u] }}</ElCheckbox></ElCheckboxGroup>
      </ElFormItem>
      <ElFormItem label="获取方式" :error="errors.method">
        <ElSelect v-model="form.method"><ElOption v-for="m in SOURCE_METHODS" :key="m" :value="m" :label="SOURCE_METHOD[m]" /></ElSelect>
      </ElFormItem>
      <ElFormItem v-if="form.method === 'api'" label="密钥的环境变量名" :error="errors.keyVariable"><ElInput v-model="form.keyVariable" class="address" placeholder="SOURCE_KEY_…" /></ElFormItem>
      <div v-if="form.uses.includes('fetch')" class="pair">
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
.address :deep(input) { font-family: var(--font-mono); font-size: var(--font-size-caption); }
.actions { display: flex; justify-content: flex-end; }
</style>
