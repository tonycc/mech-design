<script setup lang="ts">
import { markWords } from '@mech-design/shared/highlight';
import { computed } from 'vue';
const props = defineProps<{ text: string; words?: string[] | undefined }>();
const parts = computed(() => markWords(props.text, props.words ?? []));
</script>

<template><template v-for="(p, i) in parts" :key="i"><mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template></template></template>
