<script setup lang="ts">
import { CoverageInput } from '@mech-design/shared/change';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { ALL_COUNTRIES, COMMON_COUNTRIES, countryName } from '../lib/labels.ts';
import { domains } from '../lib/state.ts';

/** from 是重新检索的那一条，带出它的检索式和数据源 */
const props = defineProps<{ from: Api['coverage'][number] | null }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const COUNTRIES = [...COMMON_COUNTRIES, ...ALL_COUNTRIES.filter((c) => !COMMON_COUNTRIES.includes(c))];
const UNCHECKED = '未核对';
const { from } = props;
const form = reactive({
  country: from?.country ?? '',
  /** 品类和部位，用 / 隔开 */
  place: from ? `${from.domainId}/${from.componentSlot}` : '',
  query: from?.query ?? '',
  dataSource: from?.dataSource ?? '',
  result: UNCHECKED,
  note: '',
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
  const [domain = '', slot = ''] = form.place.split('/');
  const input = { domain, slot, country: form.country, query: form.query, dataSource: form.dataSource, result: form.result === UNCHECKED ? null : form.result, note: form.note };
  const checked = CoverageInput.safeParse(input);
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[String(i.path[0])] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    await saveApi('POST', 'coverage', checked.data);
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
  <ElDialog v-model="visible" title="登记采集记录" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <div class="pair">
        <ElFormItem label="地区" :error="errors.country">
          <ElSelect v-model="form.country" filterable placeholder="请选择"><ElOption v-for="c in COUNTRIES" :key="c" :label="countryName(c)" :value="c" /></ElSelect>
        </ElFormItem>
        <ElFormItem label="部位" :error="errors.domain">
          <ElSelect v-model="form.place" filterable placeholder="请选择">
            <ElOptionGroup v-for="d in domains" :key="d.id" :label="d.name"><ElOption v-for="s in d.slots" :key="s.id" :label="s.name" :value="`${d.id}/${s.id}`" /></ElOptionGroup>
          </ElSelect>
        </ElFormItem>
      </div>
      <ElFormItem label="检索式" :error="errors.query"><ElInput v-model="form.query" type="textarea" :rows="3" maxlength="5000" /></ElFormItem>
      <ElFormItem label="数据源" :error="errors.dataSource"><ElInput v-model="form.dataSource" maxlength="200" /></ElFormItem>
      <ElFormItem label="与官方库核对">
        <ElRadioGroup v-model="form.result"><ElRadio v-for="r in [UNCHECKED, '一致', '不一致']" :key="r" :value="r">{{ r }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <ElFormItem v-if="form.result === '不一致'" label="差异" :error="errors.note"><ElInput v-model="form.note" type="textarea" :rows="2" maxlength="1000" /></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; overflow-wrap: anywhere; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; }
@media (max-width: 820px) {
  .pair { grid-template-columns: 1fr; }
}
</style>
