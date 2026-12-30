<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import ChangeOrigin from '../components/ChangeOrigin.vue';
import DifferenceTable from '../components/DifferenceTable.vue';
import PageState from '../components/PageState.vue';
import StatusTag from '../components/StatusTag.vue';
import ListPages from '../components/ListPages.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { RECORD_NAME, timeText } from '../lib/labels.ts';
import { pageTitle } from '../lib/state.ts';
import { GROUPS_PER_PAGE, usePages } from '../lib/pages.ts';

type Version = Api['recordHistory']['versions'][number];
const route = useRoute();
const { data, error, loading, reload } = useApi<Api['recordHistory']>(() => (route.params.id ? { path: `history/${encodeURIComponent(String(route.params.kind))}/${encodeURIComponent(String(route.params.id))}` } : null));
watch([data, () => route.path], () => { if (data.value) pageTitle.value = data.value.title; }, { flush: 'post' });
const paged = usePages(() => data.value?.versions ?? [], { size: GROUPS_PER_PAGE });
const link = computed(() => (data.value?.versions[0]?.state === 'now' && data.value.kind === 'patent' ? `/patent/${encodeURIComponent(data.value.recordId)}` : undefined));

const chosen = ref<Version | null>(null);
const visible = ref(false);
const saving = ref(false);
const failure = ref('');
function choose(version: Version) {
  chosen.value = version;
  failure.value = '';
  visible.value = true;
}
async function restore() {
  if (saving.value) return;
  saving.value = true;
  failure.value = '';
  try {
    await saveApi('POST', `history/${chosen.value!.id}/restore`, { basis: data.value!.basis });
    visible.value = false;
    ElMessage.success('已列入“发布更新”，发布后生效');
    void reload();
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="ops-page">
    <PageState v-if="error || !data" :loading="loading" :error="error" @retry="reload" />
    <template v-else>
      <section v-for="(v, i) in paged.rows" :key="v.id" class="content-panel content-panel--flush">
        <div class="panel-header">
          <template v-if="!i"><span>{{ RECORD_NAME[data.kind] }}</span><RouterLink v-if="link" :to="link" class="mono">{{ data.recordId }}</RouterLink><span v-else class="mono">{{ data.recordId }}</span></template>
          <h2 class="panel-title tabular">{{ timeText(v.at) }}</h2><StatusTag tone="info">{{ v.action }}</StatusTag><ChangeOrigin :entry="v" /><span v-if="v.version" class="muted tabular">版本 {{ v.version }}</span>
          <span class="state"><span v-if="v.state === 'now'" class="muted">现在的内容</span><RouterLink v-else-if="v.state === 'pending'" to="/publish">待发布</RouterLink><ElButton v-else-if="v.state === 'restorable'" :aria-label="`恢复到 ${timeText(v.at)} 的内容`" @click="choose(v)">恢复到这一版</ElButton><span v-else-if="v.reason" class="muted">{{ v.reason }}</span></span>
        </div>
        <DifferenceTable :rows="v.differences" />
      </section>
      <ListPages :pages="paged" />
    </template>
    <ElDialog v-model="visible" title="恢复到这一版" width="min(720px, calc(100vw - 28px))" :close-on-click-modal="false">
      <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
      <template v-if="chosen">
        <DifferenceTable :rows="chosen.preview" :heads="['现在', '恢复后']" />
        <p class="muted note">先列入“发布更新”，发布后生效。{{ data?.kind === 'patent' ? '法律状态和公开文本保留现在的。' : '' }}</p>
      </template>
      <template #footer><ElButton :disabled="saving" @click="visible = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="restore">列入发布更新</ElButton></template>
    </ElDialog>
  </div>
</template>

<style scoped>
.state { margin-left: auto; }
.failure { margin-bottom: var(--spacing-card); white-space: pre-line; overflow-wrap: anywhere; }
.note { margin-top: var(--spacing-card); }
</style>
