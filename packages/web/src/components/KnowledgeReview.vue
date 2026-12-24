<script setup lang="ts">
import { requiresApproval } from '@mech-design/shared/review-state';
import { computed } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';
import { canReview, mark, reviewOf, useAction } from '../lib/review.ts';

const props = defineProps<{ item: Api['knowledge'][number] }>();
const { busy, failure, act } = useAction();
/** 失效模式和设计基线由研发负责人审定，不在这里标 */
const open = computed(() => canReview.value && !requiresApproval(props.item.kind) && !reviewOf(props.item));
const check = () => act(async () => {
  const { reviewedBy, reviewedOn } = await saveApi<Api['knowledgeReviewed']>('PUT', `knowledge/${encodeURIComponent(props.item.recordId)}/review`, { version: props.item.contentHash });
  mark(props.item, reviewedBy, reviewedOn);
});
</script>

<template>
  <button v-if="open" class="text-link" :disabled="busy" :aria-label="`标为已核对 ${item.recordId}`" @click="check">标为已核对</button>
  <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
</template>
