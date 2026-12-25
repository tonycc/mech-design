<script lang="ts">
import type { Api } from '../lib/api.ts';

type Check = Api['patent']['rights'][number]['customers'][number];
/** 一个国家和要改的查册；没有 check 的是新登记 */
export interface Target { country: string; check: Pick<Check, 'docId' | 'updatedAt'> & Partial<Check> | null }
</script>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { saveApi } from '../lib/api.ts';
import { CHECK_RESULT, countryName, type Light } from '../lib/labels.ts';

const props = defineProps<{ docId: string; publications: string[]; targets: Target[] }>();
defineEmits<{ close: [] }>();

const LIGHTS: Light[] = ['RED', 'YELLOW', 'WHITE'];
const check = props.targets[0]!.check;
const countries = props.targets.map((t) => t.country);
/** 各国现在的那一条；保存一个就更新一个，中途失败后重新保存不会当成别人改过 */
const current = new Map(props.targets.map((t) => [t.country, t.check]));
const form = reactive({
  // 查册按国进行：新登记时有多个国家的，须自己选，免得一次把几十个国家都标成失效
  countries: check || countries.length === 1 ? [...countries] : [],
  statusLight: check?.statusLight ?? null as Light | null,
  registerName: check?.registerName ?? '',
  queryRef: check?.queryRef ?? '',
  checkedBy: check?.checkedBy ?? '',
  checkedOn: check?.checkedOn ?? '',
  note: check?.note ?? '',
});
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<Record<string, string>>({});
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

const REQUIRED = { countries: '请选择国家', statusLight: '请选择查册结论', registerName: '请填写登记簿', queryRef: '请填写查询编号', checkedBy: '请填写查册人', checkedOn: '请选择查册日期' } as const;

async function save() {
  if (saving.value) return;
  failure.value = '';
  errors.value = {};
  for (const [key, message] of Object.entries(REQUIRED)) if (!String(form[key as keyof typeof REQUIRED] ?? '').trim()) errors.value[key] = message;
  if (Object.keys(errors.value).length) return;
  saving.value = true;
  try {
    const { countries: chosen, ...rest } = form;
    const body = { ...rest, note: rest.note.trim() || null, publications: props.publications };
    // 一次登记多个国家时逐个保存；中途失败的，已保存的照样生效，重新保存即可
    for (const country of chosen) {
      const old = current.get(country);
      const place = encodeURIComponent(country);
      current.set(country, old
        ? await saveApi<Api['checkSaved']>('PUT', `customer-checks/${encodeURIComponent(old.docId)}/${place}`, { ...body, updatedAt: old.updatedAt })
        : await saveApi<Api['checkSaved']>('POST', `patents/${encodeURIComponent(props.docId)}/customer-checks/${place}`, body));
    }
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="check ? '修改本公司查册' : '登记本公司查册'" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElFormItem label="国家" :error="errors.countries">
        <ElSelect v-if="countries.length > 1" v-model="form.countries" multiple filterable placeholder="请选择">
          <ElOption v-for="c in countries" :key="c" :label="countryName(c)" :value="c" />
        </ElSelect>
        <span v-else>{{ countryName(countries[0]!) }}</span>
      </ElFormItem>
      <ElFormItem label="查册结论" :error="errors.statusLight">
        <ElRadioGroup v-model="form.statusLight"><ElRadio v-for="l in LIGHTS" :key="l" :value="l">{{ CHECK_RESULT[l] }}</ElRadio></ElRadioGroup>
      </ElFormItem>
      <div class="pair">
        <ElFormItem label="登记簿" :error="errors.registerName"><ElInput v-model="form.registerName" maxlength="200" /></ElFormItem>
        <ElFormItem label="查询编号" :error="errors.queryRef"><ElInput v-model="form.queryRef" maxlength="200" /></ElFormItem>
        <ElFormItem label="查册人" :error="errors.checkedBy"><ElInput v-model="form.checkedBy" maxlength="200" /></ElFormItem>
        <ElFormItem label="查册日期" :error="errors.checkedOn"><ElDatePicker v-model="form.checkedOn" type="date" value-format="YYYY-MM-DD" :clearable="false" /></ElFormItem>
      </div>
      <ElFormItem label="备注"><ElInput v-model="form.note" type="textarea" :rows="3" maxlength="1000" /></ElFormItem>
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
.pair :deep(.el-date-editor) { width: 100%; }
.actions { display: flex; justify-content: flex-end; }
@media (max-width: 820px) {
  .pair { grid-template-columns: 1fr; }
}
</style>
