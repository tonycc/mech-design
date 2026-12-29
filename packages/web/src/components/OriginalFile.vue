<script setup lang="ts">
/** 保存的原件。网页来自外面，不能运行脚本；PDF 由浏览器自带的阅读器显示 */
defineProps<{ path: string; format: 'pdf' | 'html' | 'txt'; label: string }>();
</script>

<template>
  <iframe v-if="format === 'pdf'" :src="`/api/${path}`" :title="label" />
  <iframe v-else :src="`/api/${path}`" :title="label" sandbox="" />
</template>

<style scoped>
iframe { display: block; width: 100%; height: 76vh; border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--color-bg-base); }
</style>
