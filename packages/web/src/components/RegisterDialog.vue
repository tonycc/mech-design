<script setup lang="ts">
import { REGISTER_RESULTS, RegisterCheckInput } from '@mech-design/shared/change';
import { reactive, ref } from 'vue';
import { saveApi } from '../lib/api.ts';
import { countryName } from '../lib/labels.ts';

const props = defineProps<{ docId: string; publication: string; publications: string[]; countries: string[] }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const form = reactive({
  // 查册按国进行：有多个国家的须自己选，免得一次把几十个国家都标成失效
  countries: props.countries.length === 1 ? [...props.countries] : [],
  result: '',
  registerName: '',
  queryRef: '',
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
  const checked = RegisterCheckInput.safeParse({ ...form, publications: props.publications });
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[String(i.path[0])] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi('POST', `patents/${encodeURIComponent(props.docId)}/register-check`, checked.data);
    emit('saved');
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="`登记官方查册：${publication}`" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="国家或地区" :error="errors.countries">
        <ElSelect v-if="countries.length > 1" v-model="form.countries" multiple filterable placeholder="请选择"><ElOption v-for="c in countries" :key="c" :label="countryName(c)" :value="c" /></ElSelect>
        <span v-else>{{ countryName(countries[0]!) }}</span>
      </ElFormItem>
      <ElFormItem label="结果" :error="errors.result"><ElRadioGroup v-model="form.result"><ElRadio v-for="r in REGISTER_RESULTS" :key="r" :value="r">{{ r }}</ElRadio></ElRadioGroup></ElFormItem>
      <ElFormItem label="登记簿" :error="errors.registerName"><ElInput v-model="form.registerName" maxlength="200" /></ElFormItem>
      <ElFormItem label="查询编号" :error="errors.queryRef"><ElInput v-model="form.queryRef" maxlength="200" /></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; overflow-wrap: anywhere; }
.actions { display: flex; justify-content: flex-end; }
</style>
