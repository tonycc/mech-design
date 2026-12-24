<script setup lang="ts">
import { ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';

const props = defineProps<{ term: Api['terms']['candidates'][number] }>();
defineEmits<{ close: [] }>();

const doubts = props.term.sources.flatMap((s) => s.doubts.map((x) => `${s.publication} 权利要求 ${s.claimNo}：${x}`));

/** 作为新用语；用语编号里不会有 #，不会混淆 */
const NEW = '#new';
const choice = ref('');
const sameScope = ref(false);
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<{ choice?: string; same?: string }>({});

/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  const merging = choice.value !== NEW;
  errors.value = !choice.value ? { choice: '没有选择处理方式' } : merging && !sameScope.value ? { same: '含义和范围完全相同才能并入' } : {};
  if (Object.keys(errors.value).length) return;
  saving.value = true;
  try {
    await saveApi('PUT', `terms/${encodeURIComponent(props.term.id)}`, { into: merging ? choice.value : null, sameScope: merging });
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="term.name" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <ElAlert v-if="doubts.length" type="warning" :closable="false" title="复核有疑问" class="failure"><div class="doubts" tabindex="0"><div v-for="x in doubts" :key="x">{{ x }}</div></div></ElAlert>
      <ElFormItem label="处理方式" :error="errors.choice">
        <ElSelect v-model="choice" filterable @change="sameScope = false; errors = {}">
          <ElOption :value="NEW" label="作为新用语" />
          <ElOption v-for="t in term.targets" :key="t.id" :value="t.id" :label="`并入：${t.name}`" />
        </ElSelect>
      </ElFormItem>
      <ElFormItem v-if="choice && choice !== NEW" :error="errors.same"><ElCheckbox v-model="sameScope" @change="errors = {}">含义和范围完全相同</ElCheckbox></ElFormItem>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.doubts { max-height: 160px; overflow-y: auto; }
.actions { display: flex; justify-content: flex-end; }
</style>
