<script setup lang="ts">
import type { RecordName } from '@mech-design/shared/labels';
import { canReview } from '../lib/review.ts';

defineProps<{ kind: RecordName; recordId: string; label: string }>();
</script>

<template><RouterLink v-if="canReview" :to="`/history/${kind}/${encodeURIComponent(recordId)}`" :aria-label="`修改历史：${label}`">修改历史</RouterLink></template>
