<script setup lang="ts">
import { UNITS } from '@mech-design/shared/units';
import { MANUAL_KNOWLEDGE_KINDS, ManualKnowledgeCreate, SEVERITIES } from '@mech-design/shared/upload';
import { computed, reactive, ref, watch } from 'vue';
import { checkSchema } from '../lib/forms.ts';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { KNOWLEDGE_KIND } from '../lib/labels.ts';

const props = defineProps<{ kind?: string }>();
const emit = defineEmits<{ close: []; saved: [kind: string, recordId: string] }>();
const { data: manualSources } = useApi<Api['manualSources']>(() => ({ path: 'manual-sources' }));
const manualForm = reactive({
  kind: (MANUAL_KNOWLEDGE_KINDS.find((k) => k === props.kind) ?? 'mechanism') as (typeof MANUAL_KNOWLEDGE_KINDS)[number],
  statement: '',
  conditions: '',
  requiredMeasure: '',
  severity: '' as '' | (typeof SEVERITIES)[number],
  valueText: '',
  unit: '',
  metric: '',
  sourceRef: '',
  sourceAnchor: '',
});
const manualErrors = reactive<Record<string, string>>({});
const saving = ref(false);
const visible = ref(true);
const failure = ref('');
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

watch(() => manualForm.kind, (k) => {
  if (k !== 'failure_mode') {
    manualForm.requiredMeasure = '';
    manualForm.severity = '';
  }
  delete manualErrors.requiredMeasure;
});

interface SourceOption { value: string; label: string }
const sourceOptions = computed<SourceOption[]>(() => {
  const s = manualSources.value;
  if (!s) return [];
  return [
    ...s.references.map((r) => ({ value: r.refId, label: `${r.refId}  ${r.title}` })),
    ...s.patents.map((p) => ({ value: p.docId, label: `${p.docId}（${p.publication}） ${p.title}` })),
  ];
});

function querySources(query: string, cb: (list: SourceOption[]) => void) {
  const q = query.trim().toLowerCase();
  const list = q ? sourceOptions.value.filter((o) => o.label.toLowerCase().includes(q)) : sourceOptions.value;
  cb(list.slice(0, 30));
}

async function submitManual() {
  if (saving.value) return;
  failure.value = '';
  const rawValue = manualForm.valueText.trim();
  const parsedValue = rawValue === '' ? undefined : Number(rawValue);
  const badNumber = parsedValue !== undefined && !Number.isFinite(parsedValue);
  const payload = checkSchema(
    ManualKnowledgeCreate,
    {
      kind: manualForm.kind,
      statement: manualForm.statement,
      conditions: manualForm.conditions,
      requiredMeasure: manualForm.kind === 'failure_mode' ? manualForm.requiredMeasure : undefined,
      severity: manualForm.kind === 'failure_mode' ? (manualForm.severity || null) : undefined,
      value: badNumber ? undefined : parsedValue,
      unit: manualForm.unit || undefined,
      metric: manualForm.metric || undefined,
      sourceRef: manualForm.sourceRef,
      sourceAnchor: manualForm.sourceAnchor || undefined,
    },
    manualErrors,
  );
  if (badNumber) manualErrors.value = '数值须为有效数字';
  if (!payload || badNumber) return;
  saving.value = true;
  try {
    const res = await saveApi<Api['manualKnowledgeCreated']>('POST', 'knowledge/manual', payload);
    emit('saved', res.kind, res.recordId);
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" title="录入设计知识" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="submitManual">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
        <ElFormItem label="类型" :error="manualErrors.kind">
          <ElSelect v-model="manualForm.kind" aria-label="类型">
            <ElOption v-for="k in MANUAL_KNOWLEDGE_KINDS" :key="k" :value="k" :label="KNOWLEDGE_KIND[k]" />
          </ElSelect>
        </ElFormItem>
      <ElFormItem label="结论" :error="manualErrors.statement">
        <ElInput v-model="manualForm.statement" type="textarea" :rows="3" />
      </ElFormItem>
      <ElFormItem label="适用条件" :error="manualErrors.conditions">
        <ElInput v-model="manualForm.conditions" />
      </ElFormItem>
      <div v-if="manualForm.kind === 'failure_mode'" class="form-grid">
        <ElFormItem label="对应措施" :error="manualErrors.requiredMeasure">
          <ElInput v-model="manualForm.requiredMeasure" />
        </ElFormItem>
        <ElFormItem label="严重度" :error="manualErrors.severity">
          <ElSelect v-model="manualForm.severity" clearable placeholder="未核对" aria-label="严重度">
            <ElOption v-for="s in SEVERITIES" :key="s" :value="s" :label="s" />
          </ElSelect>
        </ElFormItem>
      </div>
      <div class="form-grid">
        <ElFormItem label="数值" :error="manualErrors.value">
          <ElInput v-model="manualForm.valueText" inputmode="decimal" />
        </ElFormItem>
        <ElFormItem label="单位" :error="manualErrors.unit">
          <ElSelect v-model="manualForm.unit" filterable clearable placeholder="请选择" aria-label="单位">
            <ElOption v-for="u in UNITS" :key="u" :value="u" :label="u === '1' ? '1（无量纲）' : u" />
          </ElSelect>
        </ElFormItem>
        <ElFormItem label="指标（有数值时填写）" :error="manualErrors.metric">
          <ElInput v-model="manualForm.metric" />
        </ElFormItem>
      </div>
      <div class="form-grid">
        <ElFormItem label="来源编号" :error="manualErrors.sourceRef">
          <ElAutocomplete v-model="manualForm.sourceRef" :fetch-suggestions="querySources" placeholder="专利编号或已上传文件编号" class="full">
            <template #default="{ item }">{{ item.label }}</template>
          </ElAutocomplete>
        </ElFormItem>
        <ElFormItem label="权利要求号或页码（专利说明书可不填）" :error="manualErrors.sourceAnchor">
          <ElInput v-model="manualForm.sourceAnchor" />
        </ElFormItem>
      </div>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0 16px; }
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.actions { display: flex; justify-content: flex-end; }
.full { width: 100%; }
</style>
