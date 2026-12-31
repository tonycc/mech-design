<script setup lang="ts">
import type { PendingConclusion } from '../lib/pending.ts';
import PendingBar from './PendingBar.vue';

const props = defineProps<{ item: PendingConclusion; busy: boolean; failure: string }>();
const emit = defineEmits<{ save: [edit: object, said: string]; drop: [said: string] }>();
const { record, quote } = props.item.draft;
const twin = props.item.twin!;
const amount = (value: number | null | undefined, unit: string | null | undefined) => (value === null || value === undefined ? '' : `${value}${unit && unit !== '1' ? ` ${unit}` : ''}`);
const sides = [
  { name: '已发布', recordId: twin.recordId, statement: twin.statement, conditions: twin.conditions, measure: twin.requiredMeasure, metric: twin.metric, amount: amount(twin.value, twin.unit) },
  { name: '新提炼的', recordId: '', statement: record.statement, conditions: record.conditions, measure: record.required_measure, metric: record.metric, amount: amount(record.value, record.unit) },
];
/** 只有一边写了的，另一边也写明没有，免得当成一样 */
const has = (key: 'measure' | 'metric') => sides.some((s) => s[key]);
const same = { statement: record.statement, conditions: record.conditions ?? '', metric: record.metric, value: record.value ?? null, unit: record.unit, sources: record.sources ?? [], requiredMeasure: record.required_measure };
</script>

<template>
  <div class="sides">
    <div v-for="s in sides" :key="s.name" class="side">
      <b>{{ s.name }}<RouterLink v-if="s.recordId" class="mono" :to="{ path: '/knowledge', query: { at: s.recordId } }" target="_blank" rel="noopener">{{ s.recordId }}</RouterLink></b>
      <p>{{ s.statement }}</p>
      <p class="muted">适用条件：{{ s.conditions }}</p>
      <p v-if="has('measure')" class="muted">对应措施：{{ s.measure || '没有写' }}</p>
      <p v-if="has('metric')" class="muted">{{ s.metric ? `${s.metric}：${s.amount}` : '没有写数值' }}</p>
    </div>
  </div>
  <div v-if="quote" class="panel-item"><p class="muted">新提炼的出自{{ quote.where }}</p><div class="original" :lang="quote.language">{{ quote.text }}</div></div>
  <PendingBar :failure="failure">
    <ElButton type="primary" :disabled="busy" @click="emit('drop', '保留已发布的')">同一条，保留已发布的</ElButton>
    <ElButton :disabled="busy" @click="emit('save', { ...same, into: { recordId: twin.recordId, hash: twin.hash } }, '已换成新的')">同一条，换成新的</ElButton>
    <ElButton :disabled="busy" @click="emit('save', same, '两条都保留')">不是同一条，都保留</ElButton>
  </PendingBar>
</template>

<style scoped>
.sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }
.side { display: grid; min-width: 0; align-content: start; gap: 8px; padding: 14px 16px; }
.side + .side { border-left: 1px solid var(--color-border); }
b { display: flex; gap: 10px; color: var(--color-text-heading); font-weight: 600; }
.panel-item { border-top: 1px solid var(--color-border); }
@media (max-width: 820px) { .side + .side { border-top: 1px solid var(--color-border); border-left: 0; } }
</style>
