<script setup lang="ts">
import { ref } from 'vue';
import type { Api } from '../lib/api.ts';
import ModelForm from './ModelForm.vue';

/** 没有 model 时为新增 */
defineProps<{ model: Api['models']['models'][number] | null }>();
defineEmits<{ close: [] }>();

const visible = ref(true);
const saving = ref(false);
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };
</script>

<template>
  <ElDialog v-model="visible" :title="model ? '修改大模型' : '新增大模型'" width="min(560px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ModelForm :model="model" @saving="saving = $event" @saved="visible = false">
      <template #cancel="{ saving: busy }"><ElButton :disabled="busy" @click="visible = false">取消</ElButton></template>
    </ModelForm>
  </ElDialog>
</template>
