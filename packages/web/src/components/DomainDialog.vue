<script setup lang="ts">
import { DomainCreate, Rename, SlotCreate } from '@mech-design/shared/domain-input';
import { computed, reactive, ref } from 'vue';
import { type Api, saveApi } from '../lib/api.ts';

/** 新增品类；给品类增加部位；改品类或部位的名称 */
export type DomainEdit =
  | { kind: 'domain' }
  | { kind: 'slot'; domain: string; domainName: string }
  | { kind: 'rename'; domain: string; slot?: string; name: string };
const props = defineProps<{ edit: DomainEdit }>();
const emit = defineEmits<{ close: []; created: [id: string]; added: [name: string, unchecked: number] }>();

const { edit } = props;
const title = edit.kind === 'domain' ? '新增品类' : edit.kind === 'slot' ? `增加部位：${edit.domainName}` : edit.slot ? '部位改名' : '品类改名';
const form = reactive({ name: edit.kind === 'rename' ? edit.name : '', id: '', slot: { name: '', id: '' } });
const visible = ref(true);
const saving = ref(false);
const failure = ref('');
const errors = ref<Record<string, string>>({});
const nameLabel = computed(() => (edit.kind === 'domain' ? '品类名称' : edit.kind === 'slot' ? '部位名称' : '名称'));
/** 保存还没有结果时不能关闭，否则看不到失败原因 */
const closing = (done: () => void) => { if (!saving.value) done(); };

async function save() {
  if (saving.value) return;
  failure.value = '';
  errors.value = {};
  const checked = edit.kind === 'domain' ? DomainCreate.safeParse(form) : edit.kind === 'slot' ? SlotCreate.safeParse({ name: form.name, id: form.id }) : Rename.safeParse({ name: form.name });
  if (!checked.success) {
    for (const i of checked.error.issues) errors.value[i.path.join('.')] ??= i.message;
    return;
  }
  saving.value = true;
  try {
    if (edit.kind === 'domain') emit('created', (await saveApi<Api['domainAdded']>('POST', 'domains', checked.data)).id);
    else {
      const path = `domains/${encodeURIComponent(edit.domain)}`;
      if (edit.kind === 'rename') await saveApi('PUT', edit.slot ? `${path}/slots/${encodeURIComponent(edit.slot)}` : path, checked.data);
      else emit('added', checked.data.name, (await saveApi<Api['slotAdded']>('POST', `${path}/slots`, checked.data)).unchecked);
    }
    visible.value = false;
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="visible" :title="title" width="min(480px, calc(100vw - 28px))" :close-on-click-modal="false" :before-close="closing" @closed="$emit('close')">
    <ElForm label-position="top" @submit.prevent="save">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <div :class="{ pair: edit.kind !== 'rename' }">
        <ElFormItem :label="nameLabel" :error="errors.name"><ElInput v-model="form.name" maxlength="40" autocomplete="off" /></ElFormItem>
        <ElFormItem v-if="edit.kind !== 'rename'" label="编号（保存后不能改）" :error="errors.id"><ElInput v-model="form.id" maxlength="40" autocomplete="off" autocapitalize="off" placeholder="留空自动生成" /></ElFormItem>
        <template v-if="edit.kind === 'domain'">
          <ElFormItem label="第一个部位的名称" :error="errors['slot.name']"><ElInput v-model="form.slot.name" maxlength="40" autocomplete="off" /></ElFormItem>
          <ElFormItem label="编号（保存后不能改）" :error="errors['slot.id']"><ElInput v-model="form.slot.id" maxlength="40" autocomplete="off" autocapitalize="off" placeholder="留空自动生成" /></ElFormItem>
        </template>
      </div>
      <div class="actions">
        <ElButton :disabled="saving" @click="visible = false">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="saving">保存</ElButton>
      </div>
    </ElForm>
  </ElDialog>
</template>

<style scoped>
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--spacing-card); }
/* 两列时较窄，原因会折行；组件默认让它浮在下方，会压住后面的内容 */
.pair :deep(.el-form-item__error) { position: static; }
.actions { display: flex; justify-content: flex-end; }
</style>
