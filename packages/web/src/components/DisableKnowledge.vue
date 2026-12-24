<script lang="ts">
export interface Disabled { by: string; on: string }
</script>

<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus';
import { ref } from 'vue';
import { revision, saveApi } from '../lib/api.ts';
import { can } from '../lib/session.ts';
import { loadCatalog } from '../lib/state.ts';

const props = defineProps<{ recordId: string; label: string; disabled?: Disabled | null | undefined }>();
const busy = ref(false);

async function toggle() {
  if (busy.value) return;
  const enabled = Boolean(props.disabled);
  if (!enabled) {
    try {
      await ElMessageBox.confirm('停用后查询不再返回这一条，可以在“设计知识”页恢复', '停用设计知识', { confirmButtonText: '停用', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' });
    } catch {
      return;
    }
  }
  busy.value = true;
  try {
    await saveApi('PUT', `knowledge/${encodeURIComponent(props.recordId)}/state`, { enabled });
    revision.value += 1;
    void loadCatalog();
  } catch (e) {
    ElMessage.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button v-if="can('approve')" class="text-link" :disabled="busy" :aria-label="`${disabled ? '恢复' : '停用'}：${label}`" @click="toggle">{{ disabled ? '恢复' : '停用' }}</button>
  <span v-if="disabled" class="muted">{{ disabled.by }} {{ disabled.on }} 停用</span>
</template>

<style scoped>
.text-link:disabled { cursor: default; opacity: .6; }
</style>
