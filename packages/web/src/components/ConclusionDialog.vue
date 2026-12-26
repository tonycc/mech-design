<script setup lang="ts">
import { UNITS } from '@mech-design/shared/units';
import { reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { countryName } from '../lib/labels.ts';

const props = defineProps<{ item: Api['review']['conclusions'][number] }>();
const emit = defineEmits<{ close: [] }>();

const { record } = props.item.draft;
const failing = record.kind === 'failure_mode';
const form = reactive({
  statement: record.statement, conditions: record.conditions ?? '', metric: record.metric ?? '', value: record.value === undefined ? '' : String(record.value),
  // 不在单位表里的不能沿用，须重新选
  unit: (UNITS as readonly string[]).includes(record.unit ?? '') ? record.unit! : '',
  sources: (record.sources ?? []).join('\n'), requiredMeasure: record.required_measure ?? '',
});
/** 各国说法不一致时，以哪一国的原文为准；换了就换来源，引文随之更换 */
const { versions } = props.item.draft;
const choices = versions ? [versions.source, ...versions.others.filter((v) => v.quotes).map((v) => v.source)] : [];
const nameOf = (source: string) => countryName(versions?.others.find((v) => v.source === source)?.country ?? source.slice(0, 2));
const chosen = ref(versions?.source);
/** 只换这个家族的那一条，别的来源留着 */
const choose = (source: string) => { form.sources = form.sources.split('\n').map((s) => (choices.includes(s.trim()) ? source : s)).filter((s, i, all) => all.indexOf(s) === i).join('\n'); };
/** 与已发布的一条有关的，可以换掉它，也可以另存 */
const { replaces, base } = props.item.draft;
const asNew = ref<boolean>();
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<Partial<Record<keyof typeof form | 'asNew', string>>>({});
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  const value = form.value.trim() ? Number(form.value) : null;
  const sources = form.sources.split('\n').map((s) => s.trim()).filter(Boolean);
  const found: typeof errors.value = {};
  if (!form.statement.trim()) found.statement = '请填写结论';
  if (!form.conditions.trim()) found.conditions = '请填写适用条件';
  if (value !== null && !Number.isFinite(value)) found.value = '数值须为数字';
  else if (value === null && (form.metric.trim() || form.unit)) found.value = '填写了指标或单位时，请填写数值';
  if (value !== null && !form.metric.trim()) found.metric = '有数值就必须写明指标';
  if (value !== null && !form.unit) found.unit = '有数值就必须选择单位';
  if (!sources.length) found.sources = '请填写来源';
  if (failing && !form.requiredMeasure.trim()) found.requiredMeasure = '请填写对应措施';
  if (base && asNew.value === undefined) found.asNew = '请选择换掉还是另存';
  errors.value = found;
  if (Object.keys(found).length) return;
  saving.value = true;
  try {
    const { statement, conditions, metric, unit, requiredMeasure } = form;
    await saveApi('PUT', `conclusions/${props.item.id}`, { version: props.item.version, statement, conditions, metric, value, unit: unit ?? '', sources, requiredMeasure, ...(base ? { asNew: asNew.value } : {}) });
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="修改" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="结论" :error="errors.statement"><ElInput v-model="form.statement" type="textarea" :rows="3" maxlength="2000" /></ElFormItem>
      <ElFormItem v-if="versions" label="以哪一国的原文为准">
        <ElRadioGroup v-model="chosen" @change="choose(chosen!)"><ElRadio v-for="s in choices" :key="s" :value="s">{{ nameOf(s) }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <ElFormItem label="适用条件" :error="errors.conditions"><ElInput v-model="form.conditions" maxlength="1000" /></ElFormItem>
      <ElFormItem v-if="failing" label="对应措施" :error="errors.requiredMeasure"><ElInput v-model="form.requiredMeasure" maxlength="1000" /></ElFormItem>
      <div class="pair">
        <ElFormItem label="数值" :error="errors.value"><ElInput v-model="form.value" inputmode="decimal" /></ElFormItem>
        <ElFormItem label="单位" :error="errors.unit"><ElSelect v-model="form.unit" filterable clearable placeholder="请选择"><ElOption v-for="u in UNITS" :key="u" :value="u" :label="u === '1' ? '无量纲' : u" /></ElSelect></ElFormItem>
      </div>
      <ElFormItem label="指标" :error="errors.metric"><ElInput v-model="form.metric" maxlength="100" /></ElFormItem>
      <ElFormItem label="来源（每行一个，写成“编号#权利要求号或页码”）" :error="errors.sources"><ElInput v-model="form.sources" type="textarea" :rows="2" /></ElFormItem>
      <ElFormItem v-if="base" label="保存为" :error="errors.asNew"><ElRadioGroup v-model="asNew"><ElRadio :value="false">换掉 {{ replaces }}</ElRadio><ElRadio :value="true">另存一条</ElRadio></ElRadioGroup></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--spacing-card); }
.actions { display: flex; justify-content: flex-end; }
@media (max-width: 820px) {
  .pair { grid-template-columns: 1fr; }
}
</style>
