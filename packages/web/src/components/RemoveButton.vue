<script setup lang="ts">
/** kept 是不能删除的原因；这时仍能选中，好让键盘和触屏也看得到原因；按回车或空格不收起。提示打开后由它代替 aria-description，不会念两遍 */
defineProps<{ name: string; kept?: string | undefined; busy: boolean }>();
defineEmits<{ remove: [] }>();
</script>

<template>
  <ElTooltip v-if="kept" :content="kept" :trigger="['hover', 'focus']" :trigger-keys="[]" placement="top">
    <button type="button" class="text-link kept" aria-disabled="true" :aria-label="`删除 ${name}`" :aria-description="kept">删除</button>
  </ElTooltip>
  <button v-else type="button" class="text-link danger" :disabled="busy" :aria-label="`删除 ${name}`" @click="$emit('remove')">删除</button>
</template>

<style scoped>
.danger { color: var(--color-danger-strong); }
.kept { color: var(--color-text-muted); cursor: not-allowed; }
.kept:hover { text-decoration: none; }
.text-link:disabled { cursor: default; opacity: .6; }
</style>
