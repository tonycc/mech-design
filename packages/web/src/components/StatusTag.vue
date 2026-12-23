<script setup lang="ts">
import type { Tone } from '../lib/labels.ts';
defineProps<{ tone: Tone }>();
</script>

<template><span class="tag" :class="tone"><slot /></span></template>

<style scoped>
.tag { display: inline-flex; min-height: 22px; align-items: center; padding: 3px 8px; border-radius: var(--radius-tag); color: var(--color-text-secondary); background: var(--color-bg-subtle); font-size: var(--font-size-badge); font-weight: 500; line-height: 1.3; white-space: nowrap; }
.info { color: var(--color-primary); background: var(--color-primary-light); }
.success { color: var(--color-success-strong); background: var(--color-success-light); }
.warning { color: var(--color-warning-strong); background: var(--color-warning-light); }
.danger { color: var(--color-danger-strong); background: var(--color-danger-light); }
</style>
