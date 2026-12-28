<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed } from 'vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, revision, saveApi, useApi } from '../lib/api.ts';
import { CHANGE_KIND } from '../lib/labels.ts';
import { useAction } from '../lib/review.ts';
import { loadCatalog } from '../lib/state.ts';

type Change = Api['changes']['changes'][number];
const { data, error, loading, reload } = useApi<Api['changes']>(() => ({ path: 'changes' }));
const { busy, failure, act } = useAction();
const stalePages = computed(() => [...new Set(data.value?.stalePages.map((p) => p.title))]);

/** 改成什么 */
function result(c: Change): string[] {
  if (c.kind === 'term') return [c.payload.into ? `并入：${c.payload.into.name}` : '作为新用语'];
  if (c.kind === 'approval') return c.payload.severity ? [`严重度${c.payload.severity}`] : [];
  if (c.kind === 'coverage') return [c.payload.query, c.payload.dataSource, `与官方库核对：${c.payload.result ?? '未核对'}${c.payload.note ? `，${c.payload.note}` : ''}`];
  if (c.kind === 'register') return [`${c.payload.result}　${c.payload.registerName} ${c.payload.queryRef}`];
  return [...(c.payload.statement === undefined ? [] : [`结论改为：${c.payload.statement}`]), ...(c.payload.conditions === undefined ? [] : [`适用条件改为：${c.payload.conditions}`])];
}
async function publish() {
  const { version, changes, checksum } = data.value!;
  let published = 0;
  const done = await act(async () => { ({ version: published } = await saveApi<Api['published']>('POST', 'changes/publish', { checksum })); }, {
    title: '发布更新', message: `共 ${changes.length} 项改动，发布后成为版本 ${version + 1}，所有账号都会看到。`, button: '发布',
  });
  if (done) ElMessage.success(`已发布版本 ${published}`);
  if (done || failure.value) refresh();
}
/** 用语名称和页面是否过期来自目录 */
function refresh() {
  revision.value += 1;
  void loadCatalog();
}
async function rebuild() {
  if (await act(() => saveApi('POST', 'wiki/rebuild', {}))) ElMessage.success('已重新生成');
  refresh();
}
async function withdraw(c: Change) {
  const approved = c.kind === 'correction' && data.value!.changes.some((x) => x.kind === 'approval' && x.target === c.target);
  const message = {
    correction: `报错恢复为待处理${approved ? '，针对它的审定一并撤回' : ''}`, term: '恢复为候选用语', approval: '恢复为未审定', coverage: '这次登记的内容不保留', register: '这次登记的结果不保留',
  }[c.kind];
  if (await act(() => saveApi('DELETE', `changes/${c.id}`, {}), { title: `撤回${CHANGE_KIND[c.kind]}`, message, button: '撤回' }) || failure.value) revision.value += 1;
}
</script>

<template>
  <div class="ops-page">
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" class="failure" @close="failure = ''" />
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <section class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">改动</h2><span class="muted tabular">当前版本 {{ data.version }}</span><ElButton type="primary" class="publish" :disabled="!data.changes.length || !!data.stalePages.length || busy" @click="publish">发布</ElButton></div>
        <ElTable :data="data.changes" row-key="id" class="data-table" empty-text="没有待发布的改动">
          <ElTableColumn label="类型" width="110"><template #default="{ row }: { row: Change }"><StatusTag tone="info">{{ CHANGE_KIND[row.kind] }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="内容" min-width="360">
            <template #default="{ row }: { row: Change }"><div class="stack-cell"><span>{{ row.title }}</span><span v-for="x in result(row)" :key="x">{{ x }}</span><span class="muted mono">{{ row.target }}</span></div></template>
          </ElTableColumn>
          <ElTableColumn label="提出" min-width="140"><template #default="{ row }: { row: Change }"><div class="stack-cell"><span>{{ row.by }}</span><span class="muted tabular">{{ row.on }}</span></div></template></ElTableColumn>
          <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Change }"><button class="text-link" :disabled="busy" :aria-label="`撤回：${row.title}`" @click="withdraw(row)">撤回</button></template></ElTableColumn>
        </ElTable>
      </section>
      <section v-if="stalePages.length" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">已过期的页面</h2><ElButton class="publish" :disabled="busy" @click="rebuild">重新生成</ElButton></div>
        <div v-for="title in stalePages" :key="title" class="panel-item">{{ title }}</div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.failure { white-space: pre-line; overflow-wrap: anywhere; }
.publish { margin-left: auto; }
</style>
