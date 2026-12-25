<script setup lang="ts">
import { isReviewed, requiresApproval } from '@mech-design/shared/review-state';
import { computed, ref, watch } from 'vue';
import { type Api, revision } from '../lib/api.ts';
import { approvals, loadApprovals, reloadApprovals } from '../lib/approvals.ts';
import { canApprove } from '../lib/review.ts';
import ApproveDialog from './ApproveDialog.vue';
import type { Disabled } from './DisableKnowledge.vue';

const props = defineProps<{ item: Api['structure']['structure'] & { disabled?: Disabled | null } }>();
const needed = computed(() => canApprove.value && requiresApproval(props.item.kind) && !props.item.disabled);
const pending = computed(() => approvals.value[props.item.recordId]);
const open = computed(() => Boolean(pending.value?.correction) || !isReviewed(props.item));
watch(needed, (now) => { if (now) void loadApprovals(); }, { immediate: true });
const approving = ref(false);
/** 没保存也重新读取：内容可能已经变了 */
const closed = () => {
  approving.value = false;
  void reloadApprovals();
  revision.value += 1;
};
</script>

<template>
  <template v-if="needed">
    <span v-if="pending?.approval" class="muted">{{ pending.approval.by }} {{ pending.approval.on }} 审定，待发布</span>
    <button v-else-if="open" class="text-link" :aria-label="`审定：${item.statement}`" @click="approving = true">审定</button>
    <ApproveDialog v-if="approving" :item="item" :correction="pending?.correction ?? null" @close="closed" />
  </template>
</template>
