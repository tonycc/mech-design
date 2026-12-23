<script setup lang="ts">
defineProps<{ loading?: boolean; error?: string; empty?: string }>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <ElAlert v-if="error" type="error" :closable="false" :title="error" role="alert"><button class="text-link" @click="$emit('retry')">重试</button></ElAlert>
  <section v-else class="content-panel state" :aria-busy="loading">{{ loading ? '正在读取…' : empty }}</section>
</template>

<style scoped>
.state { padding: 32px 16px; color: var(--color-text-secondary); text-align: center; }
</style>
