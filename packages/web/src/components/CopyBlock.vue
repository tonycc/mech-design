<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { ref } from 'vue';

const props = defineProps<{ text: string; label: string }>();
const shown = ref<HTMLElement>();
async function copy() {
  // 用内网 IP 以 http 访问时浏览器不给剪贴板，改为选中后复制
  const done = navigator.clipboard ? await navigator.clipboard.writeText(props.text).then(() => true, () => false) : copySelected();
  if (done) ElMessage.success('已复制');
  else ElMessage.error('没有复制成功，请选中文字后手动复制');
}
function copySelected() {
  getSelection()?.selectAllChildren(shown.value!);
  return document.execCommand('copy');
}
</script>

<template>
  <div class="block">
    <pre ref="shown" class="mono">{{ text }}</pre>
    <button type="button" class="text-link" :aria-label="`复制${label}`" @click="copy">复制</button>
  </div>
</template>

<style scoped>
.block { display: flex; align-items: flex-start; gap: 12px; padding: 12px; border-radius: var(--radius-button); background: var(--color-bg-subtle); }
pre { min-width: 0; flex: 1; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.text-link { flex: none; }
</style>
