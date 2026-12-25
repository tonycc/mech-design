<script setup lang="ts">
import type { ConfirmedKind } from '@mech-design/shared';
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import { type Api, revision, saveApi } from '../lib/api.ts';
import { CLAIM_KIND } from '../lib/labels.ts';
import { canReview, useAction } from '../lib/review.ts';
import StatusTag from './StatusTag.vue';

/** 类型由人确认的一条权利要求 */
const props = defineProps<{ data: Api['patent']; claim: Api['patent']['claims'][number] }>();
const KINDS: ConfirmedKind[] = ['independent', 'dependent', 'cross_reference', 'deleted'];
const { busy, failure, act } = useAction();
const editable = computed(() => canReview.value && props.data.patent.parseState !== 'failed');
const visible = ref(false);
const kind = ref<string>('');
const open = () => {
  kind.value = props.claim.kind;
  failure.value = '';
  visible.value = true;
};
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!busy.value) done(); };

async function save() {
  const { version, patent } = props.data;
  if (!(await act(() => saveApi('PUT', `patents/${encodeURIComponent(patent.docId)}/claim-kinds`, { version, kinds: [{ claimNo: props.claim.claimNo, kind: kind.value }] })))) return;
  visible.value = false;
  ElMessage.success('已保存');
  revision.value += 1;
}
</script>

<template>
  <StatusTag tone="neutral">人工确认</StatusTag>
  <button v-if="editable" class="text-link" :aria-label="`改权利要求 ${claim.claimNo} 的类型`" @click="open">改类型</button>
  <ElDialog v-model="visible" :title="`权利要求 ${claim.claimNo} 的类型`" width="min(460px, calc(100vw - 28px))" append-to-body :close-on-click-modal="false" :before-close="closing">
    <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
    <ElRadioGroup v-model="kind" :aria-label="`权利要求 ${claim.claimNo} 的类型`"><ElRadio v-for="k in KINDS" :key="k" :value="k">{{ CLAIM_KIND[k] }}</ElRadio><ElRadio value="to_confirm">撤销确认</ElRadio></ElRadioGroup>
    <template #footer>
      <ElButton :disabled="busy" @click="visible = false">取消</ElButton>
      <ElButton type="primary" :loading="busy" :disabled="kind === claim.kind" @click="save">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
</style>
