<script setup lang="ts">
defineProps<{ failure: string }>();
</script>

<template>
  <div v-if="failure" class="panel-item"><ElAlert type="error" :closable="false" :title="failure" role="alert" class="failure" /></div>
  <div class="panel-item bar"><slot /></div>
</template>

<style scoped>
.failure { white-space: pre-line; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.bar :deep(.el-button) { margin: 0; }
@media (max-width: 820px) { .bar :deep(.el-button) { flex: 1 0 auto; } }
</style>
