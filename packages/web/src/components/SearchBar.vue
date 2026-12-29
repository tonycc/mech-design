<script setup lang="ts">
import { ref, watch } from 'vue';
const props = defineProps<{ text?: string; label: string }>();
const emit = defineEmits<{ search: [text: string] }>();
const input = ref(props.text ?? '');
watch(() => props.text, (t) => { input.value = t ?? ''; });
</script>

<template>
  <form class="filter-bar" role="search" @submit.prevent="emit('search', input.trim())">
    <ElInput v-model="input" class="input" clearable maxlength="200" :placeholder="label" :aria-label="label" />
    <ElButton native-type="submit">搜索</ElButton>
  </form>
</template>

<style scoped>
.filter-bar { flex-wrap: nowrap; }
.input { width: 420px; min-width: 0; }
</style>
