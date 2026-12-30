<script setup lang="ts">
import { JOB_STEP_NAME } from '@mech-design/shared/job';
import { type Progress, stepsOf } from '../lib/job-steps.ts';

defineProps<{ task: Progress }>();
</script>

<template>
  <ol class="steps" aria-label="步骤">
    <li v-for="(s, i) in stepsOf(task)" :key="s.name" :class="s.state" :aria-current="s.state === 'on' ? 'step' : undefined"><b>{{ i + 1 }}</b><span>{{ JOB_STEP_NAME[s.name] }}</span><small>{{ s.label }}</small></li>
  </ol>
</template>

<style scoped>
/* 每步等宽，窄屏也排在一行 */
.steps { display: flex; margin: 0; padding: 18px 8px 16px; list-style: none; }
li { position: relative; display: flex; min-width: 0; flex: 1 1 0; flex-direction: column; align-items: center; gap: 2px; padding: 0 4px; line-height: 1.4; text-align: center; }
li + li::before { position: absolute; top: 13px; right: calc(50% + 18px); left: calc(-50% + 18px); border-top: 2px solid var(--color-border); content: ''; }
li.ok + li:not(.later)::before { border-color: var(--color-success); }
b { display: grid; width: 28px; height: 28px; place-items: center; margin-bottom: 4px; border: 2px solid var(--color-border-strong); border-radius: 50%; color: var(--color-text-secondary); background: var(--color-bg-base); font-size: var(--font-size-caption); font-variant-numeric: tabular-nums; font-weight: 600; }
span { color: var(--color-text-heading); font-weight: 500; }
small { color: var(--color-text-secondary); font-size: var(--font-size-badge); }
.ok b { border-color: var(--color-success-strong); color: var(--color-bg-base); background: var(--color-success-strong); }
.on b { border-color: var(--color-primary); color: var(--color-bg-base); background: var(--color-primary); }
.on small { color: var(--color-primary); }
.bad b { border-color: var(--color-danger-strong); color: var(--color-bg-base); background: var(--color-danger-strong); }
.bad small { color: var(--color-danger-strong); }
.hold b { border-color: var(--color-warning-strong); color: var(--color-warning-strong); }
.hold small { color: var(--color-warning-strong); }
.skip b { border-style: dashed; }
.skip span, .later span { color: var(--color-text-secondary); font-weight: 400; }
@media (max-width: 820px) {
  .steps { padding: 14px 4px; }
  li { padding: 0 2px; }
  span { font-size: var(--font-size-badge); }
}
</style>
