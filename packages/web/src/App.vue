<script setup lang="ts">
import { ElConfigProvider, ElMessageBox } from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from './components/AppShell.vue';
import PageState from './components/PageState.vue';
import { can, user } from './lib/session.ts';
import { catalog, catalogError, loadCatalog, loadSession, sessionError } from './lib/state.ts';
import LoginView from './views/LoginView.vue';

const route = useRoute();
const router = useRouter();
const denied = computed(() => Boolean(route.meta.allow && !can(route.meta.allow)));

void loadSession();
// 平台负责人的首页是待办，其他人是目录；客户环境没有待办
watch([catalog, () => route.path], () => {
  if (catalog.value && route.path === '/') void router.replace(catalog.value.collection && can('manage') ? '/todo' : '/kb');
});
watch(user, (now) => { if (!now) ElMessageBox.close(); });
</script>

<template>
  <ElConfigProvider :locale="zhCn">
    <PageState v-if="user === undefined" :loading="!sessionError" :error="sessionError" @retry="loadSession" />
    <LoginView v-else-if="!user" />
    <AppShell v-else :denied="denied">
      <PageState v-if="denied" empty="你的账号没有这个权限" />
      <RouterView v-else-if="catalog" />
      <PageState v-else :loading="!catalogError" :error="catalogError" @retry="loadCatalog" />
    </AppShell>
  </ElConfigProvider>
</template>
