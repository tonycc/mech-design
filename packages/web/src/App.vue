<script setup lang="ts">
import { ElConfigProvider, ElMessageBox } from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from './components/AppShell.vue';
import LoginOverlay from './components/LoginOverlay.vue';
import PageState from './components/PageState.vue';
import { can, expired, user } from './lib/session.ts';
import { catalog, catalogError, loadCatalog, loadSession, sessionError, setupStep } from './lib/state.ts';
import LoginView from './views/LoginView.vue';
import SetupView from './views/SetupView.vue';

const route = useRoute();
const router = useRouter();
/** 建好账号以前不用登录；以后由平台负责人登录接着配 */
const settingUp = computed(() => setupStep.value === 'account' || (setupStep.value === 'models' && can('manage')));
const denied = computed(() => Boolean(route.meta.allow && !can(route.meta.allow)));

void loadSession();
// 平台负责人的首页是待办，其他人是目录
watch([catalog, () => route.path], () => {
  if (catalog.value && route.path === '/') void router.replace(catalog.value.collection && can('manage') ? '/todo' : '/kb');
});
// 换了账号或退出时，前一个账号打开的确认框也关掉
watch(user, (now) => {
  ElMessageBox.close();
  if (now === null) document.title = '登录 · 机械设计管理平台';
});
</script>

<template>
  <ElConfigProvider :locale="zhCn">
    <PageState v-if="user === undefined || !setupStep" :loading="!sessionError" :error="sessionError" @retry="loadSession" />
    <SetupView v-else-if="settingUp" />
    <LoginView v-else-if="!user" />
    <AppShell v-else :key="user.id" :denied="denied">
      <PageState v-if="denied" empty="你的账号没有这个权限" />
      <RouterView v-else-if="catalog" />
      <PageState v-else :loading="!catalogError" :error="catalogError" @retry="loadCatalog" />
    </AppShell>
    <LoginOverlay v-if="expired" />
  </ElConfigProvider>
</template>
