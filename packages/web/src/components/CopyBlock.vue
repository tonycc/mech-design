<script setup lang="ts">
import { ElMessage } from 'element-plus';

const props = defineProps<{ text: string; label: string }>();
async function copy() {
  try {
    await navigator.clipboard.writeText(props.text);
    ElMessage.success('已复制');
  } catch {
    // 不是 https 或浏览器不允许时用不了剪贴板
    ElMessage.error('没有复制成功，请选中文字后手动复制');
  }
}
</script>

<template>
  <div class="block">
    <pre class="mono">{{ text }}</pre>
    <button type="button" class="text-link" :aria-label="`复制${label}`" @click="copy">复制</button>
  </div>
</template>

<style scoped>
.block { display: flex; align-items: flex-start; gap: 12px; padding: 12px; border-radius: var(--radius-button); background: var(--color-bg-subtle); }
pre { min-width: 0; flex: 1; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.text-link { flex: none; }
</style>
