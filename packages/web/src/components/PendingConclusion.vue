<script setup lang="ts">
import { UNITS } from '@mech-design/shared/units';
import { computed, reactive, ref } from 'vue';
import { countryName, currentWording } from '../lib/labels.ts';
import type { Hint, PendingConclusion } from '../lib/pending.ts';
import { slotName, slotsOf } from '../lib/state.ts';
import MarkedText from './MarkedText.vue';
import PendingBar from './PendingBar.vue';
import PickList from './PickList.vue';

type Version = NonNullable<PendingConclusion['draft']['versions']>['others'][number];
const props = defineProps<{ item: PendingConclusion; hint: Hint; busy: boolean; failure: string }>();
const emit = defineEmits<{ save: [edit: object, said: string]; drop: [said: string] }>();
const { task, changes } = props.hint;
const { domain, record, quote, versions, replaces, base } = props.item.draft;
/** 来源变了的，不改就是保持原来那一条 */
const keep = replaces ? '保持原样' : '不收录';
const whole = task === 'check';

const unit = props.hint.unit ?? record.unit ?? '';
const form = reactive({
  statement: props.hint.statement, conditions: props.hint.conditions, metric: record.metric ?? '', value: record.value === undefined ? '' : String(record.value),
  // 不在单位表里的不能沿用，须重新选
  unit: (UNITS as readonly string[]).includes(unit) ? unit : '',
  sources: (record.sources ?? []).join('\n'), requiredMeasure: props.hint.requiredMeasure ?? record.required_measure ?? '',
});
/** 改过的写法在原文里也标出来，好对照 */
const words = [...changes.map(([from]) => from), ...(task === 'unit' && record.value !== undefined ? [String(record.value)] : [])];

/** 没有写明部位的失效模式，选了部位的按失效模式收录；另有别的原因的也要选 */
const unplaced = props.item.reason.includes('没有写明部位');
const NONE = 'none';
const slots = ref<string[]>([]);
const slotOptions = [...slotsOf(domain).map((s) => ({ value: s.id, name: s.name })), { value: NONE, name: '不针对某个部位', note: '按机理收录' }];
const failing = computed(() => (unplaced ? Boolean(slots.value.length) && !slots.value.includes(NONE) : record.kind === 'failure_mode'));

/** 各国说法不一致时，以哪一国的原文为准；换了就换来源，引文随之更换 */
const choices = versions ? [versions.source, ...versions.others.filter((v) => v.quotes).map((v) => v.source)] : [];
const nameOf = (source: string) => countryName(versions?.others.find((v) => v.source === source)?.country ?? source.slice(0, 2));
const chosen = ref(versions?.source);
const choose = (source: string) => { form.sources = form.sources.split('\n').map((s) => (choices.includes(s.trim()) ? source : s)).filter((s, i, all) => all.indexOf(s) === i).join('\n'); };
/** 与已发布的一条有关的，可以换掉它，也可以另存 */
const asNew = ref<boolean>();
const errors = ref<Partial<Record<keyof typeof form | 'asNew' | 'slot', string>>>({});

function save() {
  const value = form.value.trim() ? Number(form.value) : null;
  const sources = form.sources.split('\n').map((s) => s.trim()).filter(Boolean);
  const found: typeof errors.value = {};
  const fraction = (text: string) => task === 'writing' && /\d\s*[/⁄]\s*\d|[¼½¾⅓⅔⅛]/u.test(text);
  if (!form.statement.trim()) found.statement = '请填写结论';
  else if (fraction(form.statement)) found.statement = '还有分数，请写成小数，如 0.5';
  if (!form.conditions.trim()) found.conditions = '请填写适用条件';
  else if (fraction(form.conditions)) found.conditions = '还有分数，请写成小数，如 0.5';
  if (value !== null && !Number.isFinite(value)) found.value = '数值须为数字';
  else if (value === null && (form.metric.trim() || form.unit)) found.value = '填写了指标或单位时，请填写数值';
  if (value !== null && !form.metric.trim()) found.metric = '有数值就必须写明指标';
  if (value !== null && !form.unit) found.unit = '有数值就必须选择单位';
  if (!found.requiredMeasure && fraction(form.requiredMeasure)) found.requiredMeasure = '还有分数，请写成小数，如 0.5';
  if (!sources.length) found.sources = '请填写来源';
  if (unplaced && !slots.value.length) found.slot = '请选择部位';
  if (failing.value && !form.requiredMeasure.trim()) found.requiredMeasure = '请填写对应措施';
  if (base && asNew.value === undefined) found.asNew = '请选择换掉还是另存';
  errors.value = found;
  if (Object.keys(found).length) return;
  const picked = slots.value.filter((s) => s !== NONE);
  emit('save', {
    statement: form.statement, conditions: form.conditions, metric: form.metric, value, unit: form.unit, sources, requiredMeasure: form.requiredMeasure,
    ...(base ? { asNew: asNew.value } : {}), ...(unplaced ? { slots: picked } : {}),
  }, !unplaced ? '已收录' : picked.length ? `已收录到${picked.map((s) => slotName(domain, s)).join('、')}` : '已按机理收录');
}
/** 表单里没有显示的几栏出错时，也要看得到 */
const hidden = computed(() => [errors.value.slot, ...(whole ? [] : [errors.value.sources]), ...(whole || task === 'unit' ? [] : [errors.value.value, errors.value.metric, errors.value.unit])].filter(Boolean).join('\n'));
</script>

<template>
  <div v-if="whole" class="panel-item reason">{{ currentWording(item.reason) }}<RouterLink v-if="replaces" class="mono" :to="{ path: '/knowledge', query: { at: replaces } }" target="_blank" rel="noopener">{{ replaces }}</RouterLink></div>
  <div v-if="quote" class="panel-item"><p v-if="whole" class="muted">{{ quote.where }}</p><div class="original" :lang="quote.language"><MarkedText :text="quote.text" :words="words" /></div></div>
  <ElTable v-if="whole && versions" :data="versions.others" row-key="source" class="data-table">
    <ElTableColumn label="国家" width="90"><template #default="{ row }: { row: Version }">{{ countryName(row.country) }}</template></ElTableColumn>
    <ElTableColumn label="原文" min-width="320"><template #default="{ row }: { row: Version }"><span v-if="row.quotes" :lang="row.language" class="quotes">{{ row.quotes.join('\n……\n') }}</span><span v-else class="muted">没有写到</span></template></ElTableColumn>
    <ElTableColumn label="不同之处" min-width="260"><template #default="{ row }: { row: Version }">{{ currentWording(row.problem ?? '') }}</template></ElTableColumn>
  </ElTable>
  <div v-if="whole && record.literal_check" class="panel-item">{{ currentWording(record.literal_check) }}</div>
  <PickList v-if="unplaced" v-model="slots" :options="slotOptions" label="部位" />
  <ElForm label-position="top" class="panel-item form" @submit.prevent="save">
    <p v-if="task === 'writing'" class="changes"><template v-if="changes.length"><span v-for="[from, to] in changes" :key="from"><del>{{ from }}</del>　→　<ins>{{ to }}</ins></span></template><template v-else>写法不用改</template></p>
    <ElFormItem label="结论" :error="errors.statement"><ElInput v-model="form.statement" type="textarea" :autosize="{ minRows: 2 }" maxlength="2000" /></ElFormItem>
    <ElFormItem v-if="whole && versions" label="以哪一国的原文为准"><ElRadioGroup v-model="chosen" @change="choose(chosen!)"><ElRadio v-for="s in choices" :key="s" :value="s">{{ nameOf(s) }}</ElRadio></ElRadioGroup></ElFormItem>
    <ElFormItem v-if="failing || (!unplaced && record.required_measure)" label="对应措施" :error="errors.requiredMeasure"><ElInput v-model="form.requiredMeasure" maxlength="1000" /></ElFormItem>
    <ElFormItem label="适用条件" :error="errors.conditions"><ElInput v-model="form.conditions" type="textarea" :autosize="{ minRows: 1 }" maxlength="1000" /></ElFormItem>
    <template v-if="whole || task === 'unit'">
      <div class="pair">
        <ElFormItem label="数值" :error="errors.value"><ElInput v-model="form.value" inputmode="decimal" /></ElFormItem>
        <ElFormItem label="单位" :error="errors.unit"><ElSelect v-model="form.unit" filterable clearable placeholder="请选择"><ElOption v-for="u in UNITS" :key="u" :value="u" :label="u === '1' ? '无量纲' : u" /></ElSelect></ElFormItem>
      </div>
      <ElFormItem label="指标" :error="errors.metric"><ElInput v-model="form.metric" maxlength="100" /></ElFormItem>
    </template>
    <template v-if="whole">
      <ElFormItem label="来源（每行一个，写成“编号#权利要求号或页码”）" :error="errors.sources"><ElInput v-model="form.sources" type="textarea" :autosize="{ minRows: 1 }" /></ElFormItem>
      <ElFormItem v-if="base" label="保存为" :error="errors.asNew"><ElRadioGroup v-model="asNew"><ElRadio :value="false">换掉 {{ replaces }}</ElRadio><ElRadio :value="true">另存一条</ElRadio></ElRadioGroup></ElFormItem>
    </template>
  </ElForm>
  <PendingBar :failure="hidden || failure"><ElButton type="primary" :disabled="busy" @click="save">收录并发布</ElButton><ElButton :disabled="busy" @click="emit('drop', replaces ? '已保持原样' : '没有收录')">{{ keep }}</ElButton></PendingBar>
</template>

<style scoped>
.reason { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--color-warning-strong); white-space: pre-line; }
.panel-item, .data-table { border-top: 1px solid var(--color-border); }
.original, .quotes { white-space: pre-line; }
.form > * { max-width: 760px; }
.form > :last-child { margin-bottom: 0; }
.changes { display: flex; flex-wrap: wrap; gap: 4px 24px; margin-bottom: 14px; }
del { color: var(--color-danger-strong); }
ins { color: var(--color-success-strong); font-weight: 600; text-decoration: none; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--spacing-card); }
@media (max-width: 820px) { .pair { grid-template-columns: 1fr; } }
</style>
