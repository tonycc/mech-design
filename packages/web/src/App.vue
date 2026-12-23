<script setup lang="ts">
import { ElConfigProvider } from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import AppShell from './components/AppShell.vue';
import PageState from './components/PageState.vue';
import { catalog, catalogError, loadCatalog } from './lib/state.ts';

void loadCatalog();
</script>

<template>
  <ElConfigProvider :locale="zhCn">
    <AppShell>
      <RouterView v-if="catalog" />
      <PageState v-else :loading="!catalogError" :error="catalogError" @retry="loadCatalog" />
    </AppShell>
  </ElConfigProvider>
</template>
