<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue';
import LoginView from '../views/LoginView.vue';

// 原生模态框在所有弹窗之上，背后的内容不能点，也不能用键盘聚焦
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const open = () => { if (dialog.value && !dialog.value.open) dialog.value.showModal(); };
let leaving = false;
onMounted(open);
onBeforeUnmount(() => {
  leaving = true;
  dialog.value?.close();
});
</script>

<template>
  <!-- 按键不传到背后，否则按 Esc 会关掉背后的弹窗 -->
  <dialog ref="dialog" aria-label="重新登录" @keydown.esc.prevent @keydown.stop @keyup.stop @cancel.prevent @close="leaving || open()"><LoginView /></dialog>
</template>

<style scoped>
dialog { width: 100vw; max-width: none; height: 100vh; max-height: none; margin: 0; padding: 0; border: 0; color: inherit; background: var(--color-bg-page); }
</style>
