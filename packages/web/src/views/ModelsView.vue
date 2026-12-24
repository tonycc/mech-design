<script setup lang="ts">
import { isSameModel, MODEL_API_NAME, MODEL_STEP_NAME, MODEL_STEPS, type ModelStep, REVIEW_OF } from '@mech-design/shared/model';
import { ElMessageBox } from 'element-plus';
import { ref } from 'vue';
import ModelDialog from '../components/ModelDialog.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';

type Model = Api['models']['models'][number];
const { data, error, loading, reload } = useApi<Api['models']>(() => ({ path: 'models' }));
const adding = ref(false);
const editing = ref<Model | null>(null);
const busy = ref('');
const result = ref<{ type: 'success' | 'error'; title: string } | null>(null);

const closed = () => {
  adding.value = false;
  editing.value = null;
  result.value = null;
  void reload();
};

/** 一次只做一件，失败时写明原因 */
async function run(name: string, work: () => Promise<unknown>, done?: string) {
  if (busy.value) return;
  busy.value = name;
  result.value = null;
  try {
    await work();
    if (done) result.value = { type: 'success', title: done };
  } catch (e) {
    result.value = { type: 'error', title: (e as Error).message };
  } finally {
    busy.value = '';
  }
}

const test = (m: Model) => run(`test-${m.id}`, async () => {
  try {
    await saveApi('POST', `models/${m.id}/test`, { revision: m.revision });
  } catch (e) {
    throw new Error(`${m.name}：${(e as Error).message}`);
  }
}, `${m.name}：调用成功`);

async function remove(m: Model) {
  const used = MODEL_STEPS.filter((s) => data.value?.steps[s] === m.id).map((s) => MODEL_STEP_NAME[s]);
  try {
    await ElMessageBox.confirm(`${m.name}${used.length ? `正用于${used.join('、')}，删除后这些步骤须重新选择` : ''}`, '删除大模型', { confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' });
  } catch {
    return;
  }
  await run('delete', () => saveApi('DELETE', `models/${m.id}`, { revision: m.revision }));
  await reload();
}

async function choose(step: ModelStep, modelId: number | undefined) {
  await run(`step-${step}`, () => saveApi('PUT', `model-steps/${step}`, { modelId: modelId ?? null }));
  await reload();
}

const chosen = (step: ModelStep) => data.value?.models.find((m) => m.id === data.value?.steps[step]);
const same = (step: ModelStep) => {
  const reviewed = REVIEW_OF[step];
  const [a, b] = [chosen(step), reviewed && chosen(reviewed)];
  return Boolean(a && b && isSameModel(a, b));
};
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="result" :type="result.type" :title="result.title" :role="result.type === 'error' ? 'alert' : 'status'" @close="result = null" />
      <div class="filter-bar"><ElButton type="primary" class="add" @click="adding = true">新增</ElButton></div>
      <section class="content-panel content-panel--flush">
        <ElTable :data="data.models" row-key="id" class="data-table" empty-text="还没有大模型">
          <ElTableColumn label="名称" min-width="160">
            <template #default="{ row }: { row: Model }"><div class="stack-cell"><span>{{ row.name }}</span><span v-if="row.key === 'unreadable'"><StatusTag tone="danger">密钥无法读取，请重新填写</StatusTag></span></div></template>
          </ElTableColumn>
          <ElTableColumn label="接口" width="130"><template #default="{ row }: { row: Model }">{{ MODEL_API_NAME[row.api] }}</template></ElTableColumn>
          <ElTableColumn label="地址" min-width="230"><template #default="{ row }: { row: Model }"><span class="mono">{{ row.url }}</span></template></ElTableColumn>
          <ElTableColumn label="模型" min-width="170"><template #default="{ row }: { row: Model }"><span class="mono">{{ row.model }}</span></template></ElTableColumn>
          <ElTableColumn label="操作" width="170" fixed="right">
            <template #default="{ row }: { row: Model }">
              <div class="row-actions">
                <button class="text-link" :disabled="Boolean(busy)" :aria-label="`测试 ${row.name}`" @click="test(row)">{{ busy === `test-${row.id}` ? '测试中' : '测试' }}</button>
                <button class="text-link" :disabled="Boolean(busy)" :aria-label="`修改 ${row.name}`" @click="editing = row">修改</button>
                <button class="text-link danger" :disabled="Boolean(busy)" :aria-label="`删除 ${row.name}`" @click="remove(row)">删除</button>
              </div>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
      <section class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">各步骤使用的模型</h2></div>
        <ElTable :data="MODEL_STEPS.map((step) => ({ step }))" row-key="step" class="data-table">
          <ElTableColumn label="步骤" min-width="125"><template #default="{ row }: { row: { step: ModelStep } }">{{ MODEL_STEP_NAME[row.step] }}</template></ElTableColumn>
          <ElTableColumn label="模型" min-width="200">
            <template #default="{ row }: { row: { step: ModelStep } }">
              <ElSelect :model-value="data.steps[row.step] ?? undefined" clearable placeholder="请选择" :disabled="Boolean(busy)" :aria-label="MODEL_STEP_NAME[row.step]" @update:model-value="choose(row.step, $event)">
                <ElOption v-for="m in data.models" :key="m.id" :value="m.id" :label="m.name" />
              </ElSelect>
            </template>
          </ElTableColumn>
          <ElTableColumn label="状态" min-width="130">
            <template #default="{ row }: { row: { step: ModelStep } }">
              <StatusTag v-if="!chosen(row.step)" tone="danger">未设置</StatusTag>
              <StatusTag v-else-if="same(row.step)" tone="warning">同模型复核</StatusTag>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
    </template>
    <ModelDialog v-if="adding || editing" :model="editing" @close="closed" />
  </div>
</template>

<style scoped>
.add { margin-left: auto; }
.row-actions { display: flex; gap: 12px; }
.danger { color: var(--color-danger-strong); }
.text-link:disabled { cursor: default; opacity: .6; }
</style>
