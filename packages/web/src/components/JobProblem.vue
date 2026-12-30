<script setup lang="ts">
import type { JobKind, JobState, ShownStep } from '@mech-design/shared/job';
import { computed } from 'vue';
import { currentWording } from '../lib/labels.ts';

/** 没有做完的原因；失败的可以重试或关闭 */
const props = defineProps<{ task: { kind: JobKind; state: JobState; step: ShownStep; problem: string | null }; busy: boolean; prefix?: string }>();
defineEmits<{ retry: []; close: [] }>();
const text = computed(() => {
  const why = currentWording(props.task.problem ?? '');
  // 前面几步都做完了，专利已经能查
  return props.task.state === 'failed' && props.task.step === 'distil' ? `提炼设计知识没有完成：${why.replace(/[。\s]+$/, '')}。专利可以照常查询` : `${props.prefix ?? ''}${why}`;
});
</script>

<template>
  <div v-if="task.problem || task.state === 'failed'" class="why" :class="{ bad: task.state === 'failed' }">
    <span>{{ text }}</span>
    <div v-if="task.state === 'failed'" class="actions"><ElButton :disabled="busy" @click="$emit('close')">关闭</ElButton><ElButton type="primary" :loading="busy" @click="$emit('retry')">重试</ElButton></div>
  </div>
</template>

<style scoped>
.why { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 13px 16px; border-radius: var(--radius-card); color: var(--color-warning-strong); background: var(--color-warning-light); }
.why.bad { color: var(--color-danger-strong); background: var(--color-danger-light); }
.why > span { min-width: 0; overflow-wrap: anywhere; white-space: pre-line; }
.actions { display: flex; margin-left: auto; }
</style>
