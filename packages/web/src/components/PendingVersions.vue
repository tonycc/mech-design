<script setup lang="ts">
import { UNITS } from '@mech-design/shared/units';
import { computed, onMounted, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { countryName, currentWording } from '../lib/labels.ts';
import { boundTo, namesOf, type PendingConclusion, sidesOf } from '../lib/pending.ts';
import PendingBar from './PendingBar.vue';

const props = defineProps<{ item: PendingConclusion; busy: boolean; failure: string }>();
const emit = defineEmits<{ save: [edit: object, said: string]; drop: [] }>();
const { record, versions } = props.item.draft;
const measured = record.value !== undefined;
const toForm = (list: ReturnType<typeof sidesOf>) => list.map((s, i) => ({ ...s, value: i || !measured ? '' : String(record.value), unit: i || !(UNITS as readonly string[]).includes(record.unit ?? '') ? '' : record.unit! }));
const sides = ref(toForm(sidesOf(props.item)));
const absent = computed(() => versions!.others.filter((v) => !v.quotes).map((v) => v.country));
/** 选中的一栏的来源；重新合并各栏以后，跟着原来选的那一国。both 是各写一条 */
const chosen = ref<string>();
const wrong = ref('');

/** 另几国的说法还没有写好时，请大模型照原文写；写好以前已经动手填的不盖掉 */
const writing = ref(false);
const unwritten = ref('');
async function write() {
  writing.value = true;
  unwritten.value = '';
  try {
    const { wordings } = await saveApi<Api['wordings']>('POST', `conclusions/${props.item.id}/wordings`, { version: props.item.version });
    if (sides.value.slice(1).every((s) => !s.statement && !s.conditions && !s.requiredMeasure && !s.value && !s.unit)) {
      const country = sides.value.find((s) => s.source === chosen.value)?.countries[0];
      sides.value = [sides.value[0]!, ...toForm(sidesOf({ draft: props.item.draft, wordings })).slice(1)];
      if (country) chosen.value = sides.value.find((s) => s.countries.includes(country))?.source;
    }
  } catch (e) {
    unwritten.value = (e as Error).message;
  } finally {
    writing.value = false;
  }
}
onMounted(() => { if (!props.item.wordings) void write(); });

/** 只换这个家族的那一条来源，别的留着 */
const sourcesOf = (source: string) => [...new Set((record.sources ?? [versions!.source]).map((s) => (s === versions!.source ? source : s)))];
const partOf = (s: (typeof sides.value)[number], bound: boolean) => ({
  statement: s.statement, conditions: bound ? boundTo(s.countries, s.conditions) : s.conditions, sources: sourcesOf(s.source), value: s.value.trim() ? Number(s.value) : null, unit: measured ? s.unit : undefined, requiredMeasure: s.requiredMeasure,
});
function save() {
  const both = chosen.value === 'both';
  const picked = both ? sides.value : sides.value.filter((s) => s.source === chosen.value);
  const lacking = picked.find((s) => !s.statement.trim() || (!both && !s.conditions.trim()) || (record.required_measure && !s.requiredMeasure.trim()) || (measured && (!s.unit || !s.value.trim() || !Number.isFinite(Number(s.value)))));
  wrong.value = !picked.length ? '请选择以哪国的原文为准' : lacking ? `请写好${namesOf(lacking.countries)}的${['结论', '适用条件', ...(record.required_measure ? ['对应措施'] : []), ...(measured ? ['数值', '单位'] : [])].join('、')}` : '';
  if (wrong.value) return;
  const [first, ...rest] = picked.map((s) => partOf(s, both));
  emit('save', { ...first, metric: record.metric, ...(both ? { also: rest } : {}) }, both ? '已各写一条' : `已收录，以${namesOf(picked[0]!.countries)}的原文为准`);
}
</script>

<template>
  <div class="sides">
    <div v-for="(s, i) in sides" :key="s.source" class="side" :class="{ on: chosen === s.source }">
      <label class="pick"><input v-model="chosen" type="radio" :value="s.source" :name="`side-${item.id}`" />以{{ namesOf(s.countries) }}为准</label>
      <p v-for="p in s.problems" :key="p" class="problem">{{ currentWording(p) }}</p>
      <div class="original" :lang="s.quotes[0]?.language">{{ s.quotes[0]?.text }}</div>
      <details v-if="s.quotes.length > 1"><summary>{{ namesOf(s.quotes.slice(1).map((q) => q.country)) }}的原文</summary><p v-for="q in s.quotes.slice(1)" :key="q.country"><span class="muted">{{ countryName(q.country) }}</span><span class="original" :lang="q.language">{{ q.text }}</span></p></details>
      <ElForm label-position="top" class="form" @submit.prevent>
        <ElFormItem label="结论"><ElInput v-model="s.statement" type="textarea" :autosize="{ minRows: 3 }" maxlength="2000" :placeholder="i && writing ? '正在照原文写…' : ''" /></ElFormItem>
        <template v-if="measured">
          <ElFormItem label="数值"><ElInput v-model="s.value" inputmode="decimal" /></ElFormItem>
          <ElFormItem label="单位"><ElSelect v-model="s.unit" filterable placeholder="请选择"><ElOption v-for="u in UNITS" :key="u" :value="u" :label="u === '1' ? '无量纲' : u" /></ElSelect></ElFormItem>
        </template>
        <ElFormItem v-if="record.required_measure" label="对应措施"><ElInput v-model="s.requiredMeasure" type="textarea" :autosize="{ minRows: 1 }" maxlength="1000" /></ElFormItem>
        <ElFormItem label="适用条件"><ElInput v-model="s.conditions" type="textarea" :autosize="{ minRows: 1 }" maxlength="1000" /></ElFormItem>
      </ElForm>
    </div>
  </div>
  <div v-if="unwritten" class="panel-item"><ElAlert type="warning" :closable="false" :title="`另几国的结论没有写好，请照原文填写。${unwritten}`"><button class="text-link" @click="write">重试</button></ElAlert></div>
  <label class="both" :class="{ on: chosen === 'both' }"><input v-model="chosen" type="radio" value="both" :name="`side-${item.id}`" /><b>各写一条</b>分别注明适用的国家</label>
  <p v-if="absent.length" class="panel-item muted">{{ namesOf(absent) }}的原文没有写到</p>
  <PendingBar :failure="wrong || failure"><ElButton type="primary" :disabled="busy" @click="save">收录并发布</ElButton><ElButton :disabled="busy" @click="emit('drop')">都不收录</ElButton></PendingBar>
</template>

<style scoped>
.sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }
.side { display: flex; min-width: 0; flex-direction: column; gap: 10px; padding: 14px 16px; border-top: 3px solid transparent; }
.side + .side { border-left: 1px solid var(--color-border); }
.side.on { border-top-color: var(--color-primary); background: var(--color-primary-light); }
.pick, .both { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.pick, .both b { color: var(--color-text-heading); font-weight: 600; }
.both { padding: 12px 16px; border-top: 1px solid var(--color-border); }
.both.on { background: var(--color-primary-light); }
input[type="radio"] { margin: 0; accent-color: var(--color-primary); }
.problem { color: var(--color-warning-strong); }
.side > .original { flex: 1; white-space: pre-line; }
summary { color: var(--color-primary); cursor: pointer; }
details p { display: grid; gap: 2px; margin-top: 8px; }
.form :deep(.el-form-item:last-child) { margin-bottom: 0; }
.panel-item { border-top: 1px solid var(--color-border); }
@media (max-width: 820px) { .side + .side { border-top: 1px solid var(--color-border); border-left: 0; } }
</style>
