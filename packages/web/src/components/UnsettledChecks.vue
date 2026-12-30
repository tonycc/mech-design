<script setup lang="ts">
import { ElMessageBox } from 'element-plus';
import { ref } from 'vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { CHECK_RESULT, countryName } from '../lib/labels.ts';
import { usePages } from '../lib/pages.ts';
import PageState from './PageState.vue';
import ListPages from './ListPages.vue';

type Check = Api['unsettledChecks'][number];
const PROBLEM: Record<Check['problem'], string> = { several: '对应到多件专利', disagree: '查册结论不一致', outdated: '登记后有新的公开文本，须重新核对', no_right: '专利在该国没有法律状态', removed: '专利已不在库里' };
const { data, error, reload } = useApi<Api['unsettledChecks']>(() => ({ path: 'customer-checks/unsettled' }));
const paged = usePages(() => data.value ?? [], { name: 'checks' });
const busy = ref(false);
const failure = ref('');

async function revoke(c: Check) {
  if (busy.value) return;
  try {
    await ElMessageBox.confirm(`撤销 ${c.docId} 在${countryName(c.country)}的查册“${CHECK_RESULT[c.statusLight]}”，不能恢复`, '撤销本公司查册', { confirmButtonText: '撤销', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' });
  } catch {
    return;
  }
  failure.value = '';
  busy.value = true;
  try {
    await saveApi('DELETE', `customer-checks/unsettled/${encodeURIComponent(c.docId)}/${encodeURIComponent(c.country)}`, { updatedAt: c.updatedAt });
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
  await reload();
}
</script>

<template>
  <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
  <PageState v-if="error" :error="error" @retry="reload" />
  <section v-else-if="data?.length" class="content-panel content-panel--flush">
    <div class="panel-header"><h2 class="panel-title">本公司查册待处理</h2></div>
    <ElTable :data="paged.rows" :row-key="(c: Check) => `${c.docId} ${c.country}`" class="data-table">
      <ElTableColumn label="登记的编号" min-width="170"><template #default="{ row }: { row: Check }"><span class="mono">{{ row.docId }}</span></template></ElTableColumn>
      <ElTableColumn label="国家" min-width="90"><template #default="{ row }: { row: Check }">{{ countryName(row.country) }}</template></ElTableColumn>
      <ElTableColumn label="查册结论" min-width="240">
        <template #default="{ row }: { row: Check }">
          <div class="stack-cell">
            <span>{{ CHECK_RESULT[row.statusLight] }}　{{ row.registerName }} <span class="mono">{{ row.queryRef }}</span></span>
            <span class="muted">{{ row.checkedBy }} {{ row.checkedOn }}</span>
            <span v-if="row.note" class="muted">{{ row.note }}</span>
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn label="原因" min-width="220">
        <template #default="{ row }: { row: Check }">
          <div class="stack-cell">
            <span>{{ PROBLEM[row.problem] }}</span>
            <RouterLink v-for="p in row.patents" :key="p.docId" class="mono" :to="`/patent/${encodeURIComponent(p.docId)}`">{{ p.effectivePublication }}</RouterLink>
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Check }"><button class="text-link" :disabled="busy" :aria-label="`撤销 ${row.docId} 在${countryName(row.country)}的本公司查册`" @click="revoke(row)">撤销</button></template></ElTableColumn>
    </ElTable>
    <ListPages :pages="paged" />
  </section>
</template>

<style scoped>
.text-link:disabled { cursor: default; opacity: .6; }
</style>
