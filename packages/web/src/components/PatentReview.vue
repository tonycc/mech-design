<script setup lang="ts">
import { isReviewed } from '@mech-design/shared/review-state';
import { ElMessage } from 'element-plus';
import { computed } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { canReview, useAction } from '../lib/review.ts';
import StatusTag from './StatusTag.vue';

const props = defineProps<{ data: Api['patent'] }>();
const emit = defineEmits<{ changed: [] }>();
const { busy, failure, act } = useAction();

const reviewed = computed(() => isReviewed(props.data.patent));
const unsure = computed(() => props.data.claims.some((c) => c.kind === 'to_confirm'));
const complete = computed(() => {
  const independent = props.data.claims.filter((c) => c.kind === 'independent');
  return independent.length > 0 && independent.every((c) => c.elements?.length);
});
const path = computed(() => `patents/${encodeURIComponent(props.data.patent.docId)}`);
const body = () => ({ version: props.data.version });
/** 失败时也重新读取：多半是内容已经变了 */
const done = () => emit('changed');

const check = () => act(() => saveApi('PUT', `${path.value}/review`, body())).then(done);
async function split(again: boolean) {
  const confirm = again ? undefined : { title: '退回重拆', message: '重新拆解完成前显示黄灯，不参与比对', button: '退回重拆' };
  if (await act(() => saveApi('POST', `${path.value}/split`, body()), confirm)) ElMessage.success('已排队，可在“任务”页查看');
  done();
}
</script>

<template>
  <div class="review">
    <span v-if="reviewed" class="muted">{{ data.patent.reviewedBy }} 已核对 {{ data.patent.reviewedOn }}</span>
    <StatusTag v-else tone="warning">未经人工核对</StatusTag>
    <template v-if="canReview">
      <RouterLink v-if="unsure && complete" :to="{ path: '/review', query: { at: `kinds-${data.patent.docId}` } }">确认权利要求类型</RouterLink>
      <button v-else-if="complete && !reviewed" class="text-link" :disabled="busy" @click="check">标为已核对</button>
      <button v-if="data.patent.parseState === 'elements_done'" class="text-link" :disabled="busy" @click="split(false)">退回重拆</button>
      <button v-else-if="data.patent.splitProblem && data.claims.some((c) => c.kind === 'independent')" class="text-link" :disabled="busy" @click="split(true)">重新拆解</button>
    </template>
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" class="failure" @close="failure = ''" />
  </div>
</template>

<style scoped>
.review { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; }
.failure { flex-basis: 100%; white-space: pre-line; }
</style>
