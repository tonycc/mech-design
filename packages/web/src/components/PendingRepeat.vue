<script setup lang="ts">
import type { PendingConclusion } from '../lib/pending.ts';
import PendingBar from './PendingBar.vue';

const props = defineProps<{ item: PendingConclusion; busy: boolean; failure: string }>();
const emit = defineEmits<{ save: [edit: object, said: string]; drop: [said: string] }>();
const { record, quote } = props.item.draft;
const twin = props.item.twin!;
const same = { statement: record.statement, conditions: record.conditions ?? '', metric: record.metric, value: record.value ?? null, unit: record.unit, sources: record.sources ?? [], requiredMeasure: record.required_measure };
</script>

<template>
  <div class="sides">
    <div class="side"><b>已发布　<RouterLink class="mono" :to="{ path: '/knowledge', query: { at: twin.recordId } }" target="_blank" rel="noopener">{{ twin.recordId }}</RouterLink></b><p>{{ twin.statement }}</p><p class="muted">适用条件：{{ twin.conditions }}</p></div>
    <div class="side"><b>新提炼的</b><p>{{ record.statement }}</p><p class="muted">适用条件：{{ record.conditions }}</p></div>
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
b { color: var(--color-text-heading); font-weight: 600; }
.panel-item { border-top: 1px solid var(--color-border); }
@media (max-width: 820px) { .side + .side { border-top: 1px solid var(--color-border); border-left: 0; } }
</style>
