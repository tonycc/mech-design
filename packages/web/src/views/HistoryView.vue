<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ChangeOrigin from '../components/ChangeOrigin.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, useApi } from '../lib/api.ts';
import { RECORD_NAME, timeText } from '../lib/labels.ts';

type Row = Api['history']['rows'][number];
const route = useRoute();
const router = useRouter();
/** 条件写在地址里，看完一条返回时还在 */
const asked = computed(() => {
  const of = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined) || undefined;
  return { q: of('q'), who: of('who'), before: of('before') };
});
const q = ref('');
watch(() => asked.value.q, (now) => { q.value = now ?? ''; }, { immediate: true });
const { data, error, reload } = useApi<Api['history']>(() => (route.path === '/history' ? { path: 'history', query: asked.value } : null));
const go = (change: Partial<typeof asked.value>) => void router.push({ path: '/history', query: Object.fromEntries(Object.entries({ ...asked.value, before: undefined, ...change }).filter(([, v]) => v)) as Record<string, string> });
const last = computed(() => data.value?.rows.at(-1)?.id);
</script>

<template>
  <div class="ops-page">
    <section class="content-panel content-panel--flush">
      <form class="panel-header" role="search" @submit.prevent="go({ q: q.trim() })">
        <ElInput v-model="q" type="search" clearable placeholder="编号、内容或姓名" aria-label="查找" maxlength="200" class="search" @clear="go({ q: '' })" />
        <ElSelect :model-value="asked.who ?? 'all'" aria-label="由谁改" class="who" @change="(who: string) => go({ q: q.trim(), who: who === 'all' ? undefined : who })"><ElOption value="all" label="人和程序" /><ElOption value="person" label="人" /><ElOption value="program" label="任务和程序" /></ElSelect>
        <ElButton native-type="submit">查找</ElButton>
      </form>
      <p v-if="error || !data" class="panel-item muted" role="status">{{ error || '正在读取…' }}<button v-if="error" class="text-link again" @click="reload">重试</button></p>
      <ElTable v-else :data="data.rows" row-key="id" class="data-table" :empty-text="asked.q || asked.who || asked.before ? '没有符合条件的改动' : '第一次导入以后还没有改动'">
        <ElTableColumn label="时间" width="150"><template #default="{ row }: { row: Row }"><span class="tabular">{{ timeText(row.at) }}</span></template></ElTableColumn>
        <ElTableColumn label="内容" min-width="300">
          <template #default="{ row }: { row: Row }"><div class="stack-cell"><span>{{ row.title }}</span><span class="muted">{{ RECORD_NAME[row.kind] }} <span class="mono">{{ row.recordId }}</span></span></div></template>
        </ElTableColumn>
        <ElTableColumn label="做了什么" min-width="130">
          <template #default="{ row }: { row: Row }"><div class="stack-cell"><span><StatusTag tone="info">{{ row.action }}</StatusTag></span><span v-if="row.version" class="muted tabular">版本 {{ row.version }}</span></div></template>
        </ElTableColumn>
        <ElTableColumn label="由谁" min-width="120"><template #default="{ row }: { row: Row }"><ChangeOrigin :entry="row" /></template></ElTableColumn>
        <ElTableColumn label="改动" min-width="200"><template #default="{ row }: { row: Row }">{{ row.changed }}</template></ElTableColumn>
        <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Row }"><RouterLink :to="`/history/${row.kind}/${encodeURIComponent(row.recordId)}`" :aria-label="`查看：${row.title}`">查看</RouterLink></template></ElTableColumn>
      </ElTable>
    </section>
    <div v-if="data && (data.more || asked.before)" class="filter-bar">
      <ElButton v-if="asked.before" @click="go({})">最新的</ElButton>
      <ElButton v-if="data.more" @click="go({ before: String(last) })">更早的</ElButton>
    </div>
  </div>
</template>

<style scoped>
.again { margin-left: 10px; }
.search { width: 280px; }
.who { width: 150px; }
</style>
