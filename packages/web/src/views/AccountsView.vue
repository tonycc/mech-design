<script setup lang="ts">
import { ROLE_NAME } from '@mech-design/shared/account';
import { ElMessageBox } from 'element-plus';
import { ref } from 'vue';
import AccountDialog from '../components/AccountDialog.vue';
import PageState from '../components/PageState.vue';
import PasswordDialog from '../components/PasswordDialog.vue';
import StatusTag from '../components/StatusTag.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { user } from '../lib/session.ts';
import { usePages } from '../lib/pages.ts';

type Account = Api['accounts'][number];
const { data, error, loading, reload } = useApi<Api['accounts']>(() => ({ path: 'accounts' }));
const paged = usePages(() => data.value ?? []);
const adding = ref(false);
const resetting = ref<Account | null>(null);
const busy = ref(false);
const failure = ref('');
const closed = () => {
  adding.value = false;
  resetting.value = null;
  void reload();
};

async function toggle(a: Account) {
  if (busy.value) return;
  if (a.enabled) {
    try {
      await ElMessageBox.confirm(`停用后 ${a.displayName} 立即退出，不能再登录`, '停用账号', { confirmButtonText: '停用', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' });
    } catch {
      return;
    }
  }
  failure.value = '';
  busy.value = true;
  try {
    await saveApi('PUT', `accounts/${a.id}/state`, { enabled: !a.enabled });
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
  await reload();
}
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />
      <section class="content-panel content-panel--flush">
        <div class="panel-header"><span class="muted">{{ data.length }} 个账号</span><ElButton type="primary" class="panel-end" @click="adding = true">新增</ElButton></div>
        <ElTable :data="paged.rows" row-key="id" class="data-table">
          <ElTableColumn label="姓名" min-width="150" prop="displayName" />
          <ElTableColumn label="账号" min-width="140"><template #default="{ row }: { row: Account }"><span class="mono">{{ row.username }}</span></template></ElTableColumn>
          <ElTableColumn label="角色" min-width="120"><template #default="{ row }: { row: Account }">{{ ROLE_NAME[row.role] }}</template></ElTableColumn>
          <ElTableColumn label="状态" width="100"><template #default="{ row }: { row: Account }"><StatusTag :tone="row.enabled ? 'success' : 'neutral'">{{ row.enabled ? '启用' : '已停用' }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="操作" width="150" fixed="right">
            <template #default="{ row }: { row: Account }">
              <div v-if="row.id !== user?.id" class="row-actions">
                <button class="text-link" :aria-label="`重设 ${row.displayName} 的密码`" @click="resetting = row">重设密码</button>
                <button class="text-link" :class="{ danger: row.enabled }" :disabled="busy" :aria-label="`${row.enabled ? '停用' : '启用'} ${row.displayName}`" @click="toggle(row)">{{ row.enabled ? '停用' : '启用' }}</button>
              </div>
            </template>
          </ElTableColumn>
        </ElTable>
        <ListPages :pages="paged" />
      </section>
    </template>
    <AccountDialog v-if="adding" @close="closed" />
    <PasswordDialog v-if="resetting" :account="resetting" @close="closed" />
  </div>
</template>

<style scoped>
.row-actions { display: flex; gap: 12px; }
.danger { color: var(--color-danger-strong); }
.text-link:disabled { cursor: default; opacity: .6; }
</style>
