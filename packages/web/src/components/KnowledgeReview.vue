<script setup lang="ts">
import { isReviewed, requiresApproval } from '@mech-design/shared/review-state';
import { ElMessage } from 'element-plus';
import { computed } from 'vue';
import { type Api, revision, saveApi } from '../lib/api.ts';
import { canReview, useAction } from '../lib/review.ts';
import type { Disabled } from './DisableKnowledge.vue';

const props = defineProps<{ item: Omit<Api['knowledge'][number], 'disabled'> & { disabled?: Disabled | null } }>();
const { busy, failure, act } = useAction();
/** 失效模式和设计基线由研发负责人审定，不在这里标 */
const open = computed(() => canReview.value && !props.item.disabled && !requiresApproval(props.item.kind) && !isReviewed(props.item));
async function check() {
  if (!(await act(() => saveApi('PUT', `knowledge/${encodeURIComponent(props.item.recordId)}/review`, { version: props.item.contentHash })))) ElMessage.error(failure.value);
  // 失败多半是内容已经变了，也重新读取
  revision.value += 1;
}
</script>

<template>
  <button v-if="open" class="text-link" :disabled="busy" :aria-label="`标为已核对：${item.statement}`" @click="check">标为已核对</button>
</template>
