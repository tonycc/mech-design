<script setup lang="ts">
import { isReviewed } from '@mech-design/shared/review-state';
import { ElMessage } from 'element-plus';
import { computed } from 'vue';
import { type Api, revision, saveApi } from '../lib/api.ts';
import { canReview, useAction } from '../lib/review.ts';

const props = defineProps<{ data: Api['patent'] }>();
const { busy, failure, act } = useAction();

const reviewed = computed(() => isReviewed(props.data.patent));
const unsure = computed(() => props.data.claims.some((c) => c.kind === 'to_confirm'));
const complete = computed(() => {
  const independent = props.data.claims.filter((c) => c.kind === 'independent');
  return independent.length > 0 && independent.every((c) => c.elements?.length);
});

async function run(method: 'PUT' | 'POST', action: 'review' | 'split', confirm?: Parameters<typeof act>[1]) {
  const { version, patent } = props.data;
  const done = await act(() => saveApi(method, `patents/${encodeURIComponent(patent.docId)}/${action}`, { version }), confirm);
  if (failure.value) ElMessage.error(failure.value);
  else if (!done) return;
  else if (action === 'split') ElMessage.success('已排队，可在“待处理”的“处理任务”里查看');
  // 失败多半是内容已经变了，也重新读取
  revision.value += 1;
}
const back = () => run('POST', 'split', { title: '退回重拆', message: '重新拆解完成前显示黄灯，不参与比对', button: '退回重拆' });
</script>

<template>
  <template v-if="canReview">
    <RouterLink v-if="unsure && complete" :to="{ path: '/review', query: { at: `kinds-${data.patent.docId}` } }">确认权利要求类型</RouterLink>
    <button v-else-if="complete && !reviewed" class="text-link" :disabled="busy" @click="run('PUT', 'review')">标为已核对</button>
    <button v-if="data.patent.parseState === 'elements_done'" class="text-link" :disabled="busy" @click="back">退回重拆</button>
    <button v-else-if="data.patent.splitProblem && data.claims.some((c) => c.kind === 'independent')" class="text-link" :disabled="busy" @click="run('POST', 'split')">重新拆解</button>
  </template>
</template>
