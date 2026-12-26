<script setup lang="ts">
import { computed } from 'vue';
import { countryName } from '../lib/labels.ts';
import { can } from '../lib/session.ts';
import { catalog, domainName, slotName } from '../lib/state.ts';

/** countries 用于已选定部位的页面；gaps 按“品类 + 部位”归拢；都为 null 表示没选国家。unplaced 是还没标注部位的家族数，unchecked 是还没按这个部位标注的，补标时到 domain 那一栏 */
const props = defineProps<{ countries?: string[] | null; gaps?: { domain: string; slot: string; country: string }[] | null; unplaced?: number; unchecked?: number; domain?: string }>();
const lines = computed(() => {
  if (props.countries) return props.countries.length ? [props.countries.map(countryName).join('、')] : [];
  const groups = new Map<string, string[]>();
  for (const g of props.gaps ?? []) {
    const key = `${domainName(g.domain)}　${slotName(g.domain, g.slot)}`;
    groups.set(key, [...(groups.get(key) ?? []), countryName(g.country)]);
  }
  return [...groups].map(([name, list]) => `${name}：${list.join('、')}`);
});
const unknown = computed(() => !props.countries && !props.gaps);
</script>

<template>
  <ElAlert v-if="unplaced" type="warning" :closable="false" :title="`另有 ${unplaced} 个专利家族还没有标注部位，没有列在这里`" />
  <ElAlert v-if="unchecked" type="warning" :closable="false">
    <template #title>另有 {{ unchecked }} 个专利家族还没有按这个部位标注，没有列在这里<template v-if="domain && catalog?.collection && can('manage')">　<RouterLink :to="{ path: '/review', query: { at: `labels-${domain}` } }">补标</RouterLink></template></template>
  </ElAlert>
  <ElAlert v-if="unknown" type="warning" :closable="false" title="请先选择生产地或销售地" />
  <ElAlert v-else-if="lines.length" type="warning" :closable="false" title="未覆盖">
    <div v-for="l in lines" :key="l">{{ l }}</div>
    <div>这些地方可能还有没采集到的专利，不能当作没有风险。</div>
  </ElAlert>
</template>
