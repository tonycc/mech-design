<script setup lang="ts">
import { computed } from 'vue';
import { countryName } from '../lib/labels.ts';

/** stock 是各国在库的件数；null 表示还没有选国家 */
const props = defineProps<{ stock: { country: string; patents: number; addedOn: string | null }[] | null }>();
const held = computed(() => props.stock?.filter((s) => s.patents) ?? []);
const none = computed(() => props.stock?.filter((s) => !s.patents) ?? []);
</script>

<template>
  <ElAlert v-if="!stock" type="warning" :closable="false" title="请先选择生产地或销售地" />
  <ElAlert v-else type="warning" :closable="false" title="只查了库里已有的专利，不代表没有风险">
    <div v-if="held.length" class="stock"><span v-for="s in held" :key="s.country">{{ countryName(s.country) }} <b class="tabular">{{ s.patents }}</b> 件{{ s.addedOn ? `，最近 ${s.addedOn} 入库` : '' }}</span></div>
    <div v-if="none.length">库里没有：{{ none.map((s) => countryName(s.country)).join('、') }}</div>
  </ElAlert>
</template>

<style scoped>
.stock { display: flex; flex-wrap: wrap; gap: 2px 20px; }
</style>
