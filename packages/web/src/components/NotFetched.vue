<script setup lang="ts">
import { type Api, revision, saveApi } from '../lib/api.ts';
import { canReview, useAction } from '../lib/review.ts';

const props = defineProps<{ docId: string; state: Api['patent']['fetching'] }>();
const { busy, failure, act } = useAction();
async function retry() {
  if (await act(() => saveApi('POST', `patents/${encodeURIComponent(props.docId)}/refetch`, {}))) revision.value += 1;
}
</script>

<template>
  <ElAlert type="warning" :closable="false" :title="`这件专利还没有取到原文，不能当作没有风险。${state?.retries && !state.job ? '系统会自动重试。' : ''}`">
    <p v-if="state?.reason">{{ state.reason }}</p>
    <p v-if="failure" class="failure" role="alert">{{ failure }}</p>
    <p v-if="canReview && state" class="actions"><RouterLink v-if="state.job" :to="`/jobs/${state.job}`">正在抓取</RouterLink><template v-else><button class="text-link" :disabled="busy" @click="retry">现在重试</button><RouterLink to="/upload">上传原件</RouterLink></template></p>
  </ElAlert>
</template>

<style scoped>
.actions { display: flex; gap: 14px; margin-top: 6px; }
.failure { color: var(--color-danger-strong); }
</style>
