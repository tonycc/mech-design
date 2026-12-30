<script setup lang="ts">
import { type ImportChoice, TRANSFER_MAX_MB } from '@mech-design/shared/record-history';
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import ComparedRecords from '../components/ComparedRecords.vue';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import { type Api, download, revision, saveApi, useApi } from '../lib/api.ts';
import { fileToBase64 } from '../lib/base64.ts';
import { timeText } from '../lib/labels.ts';
import { usePages } from '../lib/pages.ts';
import { useAction } from '../lib/review.ts';
import { loadCatalog } from '../lib/state.ts';

const { data: last, error, loading, reload } = useApi<Api['exportState']>(() => ({ path: 'library' }));
const { busy, failure, act } = useAction();

async function exportAll() {
  const d = new Date();
  const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  if (await act(() => download('library/export', `知识记录-${day}.zip`))) void reload();
}

/** 比较时读到的内容，导入时用同一份，不再读磁盘 */
const picked = ref<{ name: string; data: string } | null>(null);
const compared = ref<Api['compared'] | null>(null);
const choices = ref<Record<string, ImportChoice>>({});
const input = ref<HTMLInputElement | null>(null);
const found = computed(() => (compared.value?.errors === null ? compared.value : null));
const errors = usePages(() => compared.value?.errors ?? [], { local: true });
const open = computed(() => found.value?.conflicts.filter((c) => !choices.value[c.key]).length ?? 0);
const replaced = computed(() => found.value?.conflicts.filter((c) => choices.value[c.key] === 'file').length ?? 0);
const changed = computed(() => (found.value?.updated.length ?? 0) + replaced.value);
const total = computed(() => (found.value?.added.length ?? 0) + changed.value);
function clear() {
  picked.value = compared.value = null;
  choices.value = {};
  if (input.value) input.value.value = '';
}
async function pick(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  compared.value = picked.value = null;
  choices.value = {};
  if (!file) return;
  await act(async () => {
    if (file.size > TRANSFER_MAX_MB * 1024 * 1024) throw new Error(`文件超过 ${TRANSFER_MAX_MB} MB 上限`);
    if (!file.size) throw new Error('文件是空的，请选择导出的 .zip 文件');
    picked.value = { name: file.name, data: await fileToBase64(file) };
    compared.value = await saveApi<Api['compared']>('POST', 'library/compare', { data: picked.value.data });
  });
  // 改好以后重新选同一个文件，也要再比较一次
  if (input.value) input.value.value = '';
}
const compareAgain = () => act(async () => {
  compared.value = await saveApi<Api['compared']>('POST', 'library/compare', { data: picked.value!.data });
  choices.value = {};
});
async function importAll() {
  let imported = 0;
  const done = await act(async () => {
    ({ imported } = await saveApi<Api['recordsImported']>('POST', 'library/import', { data: picked.value!.data, checksum: found.value!.checksum, choices: choices.value }));
  }, {
    title: '导入', button: '导入',
    message: `新增 ${found.value!.added.length} 条，更新 ${changed.value} 条${replaced.value ? `，其中 ${replaced.value} 条覆盖知识库里的改动` : ''}。导入后立即生效。`,
  });
  if (!done) return;
  ElMessage.success(`已导入 ${imported} 条`);
  clear();
  revision.value += 1;
  void loadCatalog();
}
</script>

<template>
  <div class="ops-page">
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" class="failure" @close="failure = ''"><button v-if="picked && !busy" class="text-link" @click="compareAgain">重新比较</button></ElAlert>
    <PageState v-if="error || !last" :loading="loading" :error="error" @retry="reload" />
    <section v-else class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">导出</h2><span v-if="last.exportedAt" class="muted tabular">上次导出 {{ timeText(last.exportedAt) }} {{ last.exportedBy }}</span><ElButton class="right" :disabled="busy" @click="exportAll">导出全部记录</ElButton></div>
      <div class="panel-item">品类与用语、专利、设计知识和采集记录，不含原件、账号和修改历史</div>
    </section>
    <section class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">导入</h2><span v-if="picked" class="muted">{{ picked.name }}</span></div>
      <div class="panel-item"><input ref="input" type="file" accept=".zip" :disabled="busy" aria-label="选择导出的 .zip 文件" @change="pick" /></div>
    </section>
    <PageState v-if="busy && !compared" loading />
    <template v-if="compared?.errors">
      <ElAlert type="error" :closable="false" role="alert" :title="`有 ${compared.errors.length} 处不合格，不能导入，知识库没有改动。改好后重新选择文件`" />
      <section class="content-panel content-panel--flush">
        <ElTable :data="errors.rows" class="data-table">
          <ElTableColumn label="文件" min-width="300"><template #default="{ row }: { row: { where: string } }"><span class="mono">{{ row.where }}</span></template></ElTableColumn>
          <ElTableColumn label="哪里不对" prop="message" min-width="300" />
        </ElTable>
        <ListPages :pages="errors" />
      </section>
    </template>
    <template v-if="found">
      <section class="content-panel overview-strip tabular"><span>新增 {{ found.added.length }}</span><span>更新 {{ found.updated.length }}</span><span :class="{ warn: found.conflicts.length }">冲突 {{ found.conflicts.length }}</span><span>相同 {{ found.same }}</span><span v-if="found.newer">知识库里的更新，保留 {{ found.newer }}</span><span>只在知识库里，不删除 {{ found.missing }}</span></section>
      <ComparedRecords v-if="found.conflicts.length" title="冲突" :records="found.conflicts" :choices="choices" :disabled="busy" @choose="(key, choice) => { choices[key] = choice; }"><span class="muted">知识库里也改过，或不是导入的</span></ComparedRecords>
      <ComparedRecords v-if="found.updated.length" title="更新" :records="found.updated" />
      <ComparedRecords v-if="found.added.length" title="新增" :records="found.added" plain />
      <div v-if="found.added.length + found.updated.length + found.conflicts.length" class="filter-bar end">
        <span v-if="open" class="muted">还有 {{ open }} 条冲突没有选</span><ElButton :disabled="busy" @click="clear">取消</ElButton><ElButton type="primary" :disabled="Boolean(open) || !total" :loading="busy" @click="importAll">导入 {{ total }} 条</ElButton>
      </div>
      <PageState v-else empty="没有要导入的内容" />
    </template>
  </div>
</template>

<style scoped>
.failure { white-space: pre-line; overflow-wrap: anywhere; }
.right { margin-left: auto; }
.warn { color: var(--color-warning-strong); }
.end { justify-content: flex-end; }
</style>
