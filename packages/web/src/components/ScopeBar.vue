<script setup lang="ts">
import { ref } from 'vue';
import { ALL_COUNTRIES, COMMON_COUNTRIES, countryName } from '../lib/labels.ts';
import { domains, scope } from '../lib/state.ts';

defineProps<{ slots?: boolean }>();
const rows = [{ key: 'make', name: '生产地' }, { key: 'sell', name: '销售地' }] as const;
const adding = ref('');
const shown = (key: 'make' | 'sell') => [...new Set([...COMMON_COUNTRIES, ...scope[key]])];
const others = (key: 'make' | 'sell') => ALL_COUNTRIES.filter((c) => !shown(key).includes(c)).map((c) => ({ value: c, label: countryName(c) }));
const toggle = (key: 'make' | 'sell', c: string) => { scope[key] = scope[key].includes(c) ? scope[key].filter((x) => x !== c) : [...scope[key], c]; };
const add = (key: 'make' | 'sell', c: string) => { if (c) toggle(key, c); adding.value = ''; };
</script>

<template>
  <section class="content-panel scope">
    <template v-if="slots">
      <template v-for="d in domains" :key="d.id">
        <span>{{ d.name }}</span>
        <div class="chips">
          <button v-for="s in d.slots" :key="s.id" class="chip" :aria-pressed="scope.domain === d.id && scope.slot === s.id" @click="Object.assign(scope, { domain: d.id, slot: s.id })">{{ s.name }}</button>
        </div>
      </template>
    </template>
    <template v-for="r in rows" :key="r.key">
      <span>{{ r.name }}</span>
      <div class="chips">
        <button v-for="c in shown(r.key)" :key="c" class="chip" :aria-pressed="scope[r.key].includes(c)" @click="toggle(r.key, c)">{{ countryName(c) }}</button>
        <ElSelectV2 :model-value="adding" class="add" filterable placeholder="添加" :aria-label="`添加${r.name}`" :options="others(r.key)" @change="add(r.key, $event)" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.scope { display: grid; grid-template-columns: auto 1fr; gap: 10px 16px; }
.scope > span { color: var(--color-text-secondary); line-height: 32px; }
.add { width: 130px; }
</style>
