<script setup lang="ts">
import { ref } from 'vue';
import PageState from '../components/PageState.vue';
import SourceDialog from '../components/SourceDialog.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { SOURCE_STATE, SOURCE_TONE } from '../lib/labels.ts';

type Source = Api['dataSources'][number];
const { data, error, loading, reload } = useApi<Api['dataSources']>(() => ({ path: 'data-sources' }));
const editing = ref<Source | null>(null);
/** 没保存也重新读取：别处改过时，再打开要看到新内容 */
const closed = () => {
  editing.value = null;
  void reload();
};
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <PageState v-if="!data.length" empty="还没有数据源" />
      <section v-else class="content-panel content-panel--flush">
        <ElTable :data="data" row-key="id" class="data-table">
          <ElTableColumn label="名称" min-width="290">
            <template #default="{ row }: { row: Source }">
              <div class="stack-cell"><span>{{ row.name }}</span><a :href="row.url" target="_blank" rel="noopener noreferrer" class="mono">{{ row.url }}</a></div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="状态" width="92"><template #default="{ row }: { row: Source }"><StatusTag :tone="SOURCE_TONE[row.state]">{{ SOURCE_STATE[row.state] }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="限速" min-width="205"><template #default="{ row }: { row: Source }">每件间隔 {{ row.intervalSeconds }} 秒，重试 {{ row.retries }} 次</template></ElTableColumn>
          <ElTableColumn label="操作" width="70" fixed="right"><template #default="{ row }: { row: Source }"><button class="text-link" :aria-label="`设置 ${row.name}`" @click="editing = row">设置</button></template></ElTableColumn>
        </ElTable>
      </section>
    </template>
    <SourceDialog v-if="editing" :source="editing" @close="closed" />
  </div>
</template>
