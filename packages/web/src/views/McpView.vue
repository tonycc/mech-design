<script setup lang="ts">
import { MCP_OUTCOME_NAME, type McpOutcome, type McpQueryName, MCP_TOOL_NAMES, MCP_TOOLS } from '@mech-design/shared/mcp';
import { ElMessageBox } from 'element-plus';
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import CopyBlock from '../components/CopyBlock.vue';
import ListPages from '../components/ListPages.vue';
import PageState from '../components/PageState.vue';
import ScopeBar from '../components/ScopeBar.vue';
import StatusTag from '../components/StatusTag.vue';
import TokenDialog from '../components/TokenDialog.vue';
import { type Api, saveApi, useApi } from '../lib/api.ts';
import { timeText, type Tone } from '../lib/labels.ts';
import { usePages, useWantedPage } from '../lib/pages.ts';
import { can } from '../lib/session.ts';
import { domains, places, scope } from '../lib/state.ts';

type Token = Api['mcpTokens'][number];
type Call = Api['mcpCalls']['rows'][number];
const route = useRoute();
const tab = computed(() => String(route.params.tab || 'conn'));
const url = `${location.origin}/mcp`;
const config = JSON.stringify({ mcpServers: { 'mech-design': { type: 'http', url, headers: { Authorization: 'Bearer <你的令牌>' } } } }, null, 2);

const tokens = useApi<Api['mcpTokens']>(() => (tab.value === 'conn' ? { path: 'mcp/tokens' } : null));
const { wanted, show } = useWantedPage();
const calls = useApi<Api['mcpCalls']>(() => (tab.value === 'calls' ? { path: 'mcp/calls', query: { page: wanted.value } } : null));
const TONE: Record<McpOutcome, Tone> = { ok: 'success', failed: 'danger', refused: 'warning' };

const owned = usePages(() => tokens.data.value ?? []);

const adding = ref(false);
const closed = () => {
  adding.value = false;
  void tokens.reload();
};
const failure = ref('');
const busy = ref(false);
async function revoke(t: Token) {
  if (busy.value) return;
  try {
    await ElMessageBox.confirm(`停用后，使用“${t.name}”的工具立即不能查询和报错，不能恢复`, '停用令牌', { confirmButtonText: '停用', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' });
  } catch {
    return;
  }
  failure.value = '';
  busy.value = true;
  try {
    await saveApi('DELETE', `mcp/tokens/${t.id}`, {});
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
  await tokens.reload();
}

const chosen = computed(() => domains.value.some((d) => d.id === scope.domain && d.slots.some((s) => s.id === scope.slot)));
/** 按所选部位和地区试查，参数与第三方工具发来的写法相同 */
const sample = (name: McpQueryName, docId?: string): object => ({
  fetch_jurisdiction_fto_set: { domain: scope.domain, countries: places.value, component_slots: [scope.slot] },
  query_domain_evidences: { domain: scope.domain, component_slot: scope.slot, countries: places.value },
  get_source_evidence_detail: { doc_ids: docId ? [docId] : [], countries: places.value },
  navigate_domain_wiki: { domain: scope.domain, entry_type: 'slot', slug: scope.slot, countries: places.value },
})[name];
const trial = ref<{ input: object; output: Api['mcpTrial'] } | null>(null);
const trying = ref<McpQueryName | null>(null);
async function run(name: McpQueryName) {
  if (trying.value) return;
  failure.value = '';
  trial.value = null;
  trying.value = name;
  const ask = (tool: McpQueryName, input: object) => saveApi<Api['mcpTrial']>('POST', `mcp/tools/${tool}`, input);
  try {
    let docId: string | undefined;
    if (name === 'get_source_evidence_detail') {
      const { result } = await ask('fetch_jurisdiction_fto_set', sample('fetch_jurisdiction_fto_set'));
      docId = (result as { families: { patents: { doc_id: string }[] }[] }).families[0]?.patents[0]?.doc_id;
      if (!docId) throw new Error('所选部位和地区没有查到专利，请换一个再试');
    }
    const input = sample(name, docId);
    trial.value = { input, output: await ask(name, input) };
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    trying.value = null;
  }
}
const TOOL_ROWS = MCP_TOOL_NAMES.map((name) => ({ name, title: MCP_TOOLS[name] }));
</script>

<template>
  <div class="ops-page">
    <div class="status-tabs">
      <RouterLink class="status-tab" :class="{ active: tab === 'conn' }" replace to="/mcp">连接</RouterLink>
      <RouterLink class="status-tab" :class="{ active: tab === 'tools' }" replace to="/mcp/tools">工具</RouterLink>
      <RouterLink v-if="can('manage')" class="status-tab" :class="{ active: tab === 'calls' }" replace to="/mcp/calls">调用记录</RouterLink>
    </div>
    <ElAlert v-if="failure" type="error" :title="failure" role="alert" @close="failure = ''" />

    <template v-if="tab === 'conn'">
      <ElAlert type="warning" :closable="false" title="提问内容会发送给你所用的工具和模型，不要写入未公开的方案和客户信息" />
      <section class="content-panel conn">
        <dl>
          <dt>地址</dt><dd class="mono">{{ url }}</dd>
          <dt>传输方式</dt><dd>Streamable HTTP</dd>
          <dt>认证</dt><dd class="mono">Authorization: Bearer &lt;你的令牌&gt;</dd>
        </dl>
        <CopyBlock :text="config" label="配置" />
      </section>
      <PageState v-if="tokens.error.value || !tokens.data.value" :loading="tokens.loading.value" :error="tokens.error.value" @retry="tokens.reload" />
      <section v-else class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title">令牌</h2><ElButton type="primary" class="add" @click="adding = true">新建</ElButton></div>
        <ElTable :data="owned.rows" row-key="id" class="data-table" empty-text="还没有令牌">
          <ElTableColumn label="名称" min-width="180" prop="name" />
          <ElTableColumn v-if="can('manage')" label="账号" min-width="130" prop="owner" />
          <ElTableColumn label="创建时间" min-width="150"><template #default="{ row }: { row: Token }"><span class="tabular">{{ timeText(row.createdAt) }}</span></template></ElTableColumn>
          <ElTableColumn label="状态" width="100"><template #default="{ row }: { row: Token }"><StatusTag :tone="row.active ? 'success' : 'neutral'">{{ row.active ? '可用' : '已停用' }}</StatusTag></template></ElTableColumn>
          <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: Token }"><button v-if="row.active" class="text-link danger" :disabled="busy" :aria-label="`停用 ${row.name}`" @click="revoke(row)">停用</button></template></ElTableColumn>
        </ElTable>
        <ListPages :pages="owned" />
      </section>
      <TokenDialog v-if="adding" @close="closed" />
    </template>

    <template v-else-if="tab === 'tools'">
      <ScopeBar slots />
      <ElAlert v-if="!chosen || !places.length" type="warning" :closable="false" title="请先选择部位和生产地或销售地" />
      <section class="content-panel content-panel--flush">
        <ElTable :data="TOOL_ROWS" row-key="name" class="data-table">
          <ElTableColumn label="工具" min-width="240"><template #default="{ row }: { row: (typeof TOOL_ROWS)[number] }"><span class="mono">{{ row.name }}</span></template></ElTableColumn>
          <ElTableColumn label="用途" min-width="180" prop="title" />
          <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }: { row: (typeof TOOL_ROWS)[number] }"><button v-if="row.name !== 'report_error'" class="text-link" :disabled="!chosen || !places.length || trying !== null" :aria-label="`试查 ${row.title}`" @click="run(row.name)">试查</button></template></ElTableColumn>
        </ElTable>
      </section>
      <PageState v-if="trying" loading />
      <section v-if="trial" class="content-panel content-panel--flush">
        <div class="panel-header"><h2 class="panel-title mono">{{ trial.output.tool }}</h2></div>
        <pre class="panel-item mono json">{{ JSON.stringify(trial.input, null, 2) }}</pre>
        <pre class="panel-item mono json tall">{{ JSON.stringify(trial.output.result, null, 2) }}</pre>
      </section>
    </template>

    <template v-else>
      <PageState v-if="calls.error.value || !calls.data.value" :loading="calls.loading.value" :error="calls.error.value" @retry="calls.reload" />
      <template v-else>
        <section class="content-panel content-panel--flush">
          <ElTable :data="calls.data.value.rows" row-key="id" class="data-table" empty-text="没有调用">
            <ElTableColumn label="时间" min-width="140"><template #default="{ row }: { row: Call }"><span class="tabular">{{ timeText(row.calledAt) }}</span></template></ElTableColumn>
            <ElTableColumn label="账号" min-width="110" prop="owner" />
            <ElTableColumn label="令牌" min-width="130" prop="token" />
            <ElTableColumn label="工具" min-width="230"><template #default="{ row }: { row: Call }"><span class="mono">{{ row.tool }}</span></template></ElTableColumn>
            <ElTableColumn label="参数" min-width="280"><template #default="{ row }: { row: Call }"><span class="mono">{{ row.arguments === null ? '' : JSON.stringify(row.arguments) }}</span></template></ElTableColumn>
            <ElTableColumn label="结果" width="100"><template #default="{ row }: { row: Call }"><StatusTag :tone="TONE[row.outcome]">{{ MCP_OUTCOME_NAME[row.outcome] }}</StatusTag></template></ElTableColumn>
          </ElTable>
          <ListPages :pages="{ ...calls.data.value, show }" />
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.conn { display: grid; gap: var(--spacing-card); }
dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; margin: 0; }
dt { color: var(--color-text-secondary); }
dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.add { margin-left: auto; }
.danger { color: var(--color-danger-strong); }
.text-link:disabled { cursor: default; opacity: .6; }
.json { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.tall { max-height: 560px; overflow: auto; }
</style>
