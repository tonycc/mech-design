<script setup lang="ts">
import { ref } from 'vue';
import PageState from '../components/PageState.vue';
import SourceDialog from '../components/SourceDialog.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { SOURCE_KIND, SOURCE_METHOD, SOURCE_STATE, SOURCE_TONE, SOURCE_USE } from '../lib/labels.ts';

type Source = Api['dataSources'][number];
const { data, error, loading, reload } = useApi<Api['dataSources']>(() => ({ path: 'data-sources' }));
/** 正在填写的数据源；新增时 source 为 null */
const editing = ref<{ source: Source | null } | null>(null);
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
      <div class="filter-bar"><ElButton type="primary" class="add" @click="editing = { source: null }">新增</ElButton></div>
      <PageState v-if="!data.length" empty="还没有数据源" />
      <section v-else class="content-panel content-panel--flush">
        <ElTable :data="data" row-key="id" class="data-table">
          <ElTableColumn label="名称" min-width="290">
            <template #default="{ row }: { row: Source }">
              <div class="stack-cell"><span>{{ row.name }}</span><a v-if="row.url" :href="row.url" target="_blank" rel="noopener noreferrer" class="mono">{{ row.url }}</a></div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="状态" width="92"><template #default="{ row }: { row: Source }"><StatusTag :tone="SOURCE_TONE[row.state]">{{ SOURCE_STATE[row.state] }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="内容" width="108"><template #default="{ row }: { row: Source }">{{ SOURCE_KIND[row.kind] }}</template></ElTableColumn>
          <ElTableColumn label="地区" prop="region" width="84" />
          <ElTableColumn label="用途" min-width="144"><template #default="{ row }: { row: Source }">{{ row.uses.map((u) => SOURCE_USE[u]).join('、') }}</template></ElTableColumn>
          <ElTableColumn label="获取方式" min-width="172">
            <template #default="{ row }: { row: Source }">
              <div class="stack-cell"><span>{{ SOURCE_METHOD[row.method] }}</span><span v-if="row.keyVariable"><StatusTag :tone="row.keyReady ? 'success' : 'danger'">{{ row.keyReady ? '密钥已设置' : '密钥未设置' }}</StatusTag></span></div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="限速" min-width="205"><template #default="{ row }: { row: Source }"><template v-if="row.intervalSeconds !== null">每件间隔 {{ row.intervalSeconds }} 秒，重试 {{ row.retries }} 次</template></template></ElTableColumn>
          <ElTableColumn label="操作" width="70" fixed="right"><template #default="{ row }: { row: Source }"><button class="text-link" :aria-label="`设置 ${row.name}`" @click="editing = { source: row }">设置</button></template></ElTableColumn>
        </ElTable>
      </section>
    </template>
    <SourceDialog v-if="editing" :source="editing.source" @close="closed" />
  </div>
</template>

<style scoped>
.add { margin-left: auto; }
</style>
