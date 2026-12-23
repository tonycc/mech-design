<script setup lang="ts">
import { type Light, LIGHT_NAME, LIGHT_TONE } from '../lib/labels.ts';
import StatusTag from './StatusTag.vue';
defineProps<{ light: Light; reason: string }>();
</script>

<template><StatusTag :tone="LIGHT_TONE[light]">{{ LIGHT_NAME[light] }} {{ reason }}</StatusTag></template>
