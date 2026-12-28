<script setup lang="ts">
import type { Difference } from '@mech-design/shared/record-history';

withDefaults(defineProps<{ rows: Difference[]; heads?: [string, string] }>(), { heads: () => ['改前', '改后'] });
</script>

<template>
  <ElTable :data="rows" class="data-table" empty-text="内容没有变">
    <ElTableColumn label="项目" width="170"><template #default="{ row }: { row: Difference }">{{ row.label }}</template></ElTableColumn>
    <ElTableColumn :label="heads[0]" min-width="220"><template #default="{ row }: { row: Difference }"><span v-if="row.before === null" class="muted">没有</span><span v-else class="value">{{ row.before }}</span></template></ElTableColumn>
    <ElTableColumn :label="heads[1]" min-width="220"><template #default="{ row }: { row: Difference }"><span v-if="row.after === null" class="muted">没有</span><span v-else class="value">{{ row.after }}</span></template></ElTableColumn>
  </ElTable>
</template>

<style scoped>
.value { white-space: pre-line; }
</style>
