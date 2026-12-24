<script setup lang="ts">
import { METHODS, type MethodStep } from '@mech-design/shared/method';
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';

const route = useRoute();
const kind = computed(() => (route.params.kind === 'document' ? 'document' : 'patent'));
const { data, error, loading, reload } = useApi<Api['models']>(() => ({ path: 'models' }));
const modelOf = ({ by }: MethodStep) => (typeof by === 'string' ? undefined : data.value?.models.find((m) => m.id === data.value?.steps[by.model]));
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink v-for="(m, k) in METHODS" :key="k" class="status-tab" :class="{ active: kind === k }" replace :to="`/method/${k}`">{{ m.name }}</RouterLink>
    </div>
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <section v-else class="content-panel content-panel--flush">
      <ElTable :data="METHODS[kind].steps" row-key="name" class="data-table">
        <ElTableColumn label="步骤" min-width="190">
          <template #default="{ row }: { row: MethodStep }"><div class="step">{{ row.name }}<StatusTag v-if="!row.open" tone="neutral">未开放</StatusTag></div></template>
        </ElTableColumn>
        <ElTableColumn label="由谁做" min-width="150">
          <template #default="{ row }: { row: MethodStep }"><template v-if="typeof row.by === 'string'">{{ row.by }}</template><template v-else-if="modelOf(row)">{{ modelOf(row)!.name }}</template><RouterLink v-else to="/models"><StatusTag tone="danger">未设置</StatusTag></RouterLink></template>
        </ElTableColumn>
        <ElTableColumn label="检查什么" prop="checks" min-width="230" />
        <ElTableColumn label="不通过时" prop="otherwise" min-width="260" />
      </ElTable>
    </section>
  </div>
</template>

<style scoped>
.step { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
</style>
