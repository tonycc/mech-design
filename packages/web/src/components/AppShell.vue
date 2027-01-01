<script setup lang="ts">
import { ArrowDown, Bell, ChatDotSquare, Collection, Connection, Cpu, Clock, DocumentChecked, Files, Finished, Grid, List, Location, Lock, Menu, SetUp, Operation, Opportunity, PriceTag, Promotion, Download, Upload, User, Warning } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { can, user } from '../lib/session.ts';
import { saves } from '../lib/api.ts';
import { jobIn } from '../lib/jobs.ts';
import { badges, catalog, loadBadges, logOut, pageHome, pageTitle } from '../lib/state.ts';
import PasswordDialog from './PasswordDialog.vue';

const props = defineProps<{ denied: boolean }>();

const route = useRoute();
const router = useRouter();
const open = ref(false);
const folded = reactive(new Set<string>());
const toggle = (name: string) => (folded.has(name) ? folded.delete(name) : folded.add(name));
const title = computed(() => (props.denied ? '没有权限' : route.meta.title ?? pageTitle.value));
watch(title, (t) => { document.title = t ? `${t} · 机械设计管理平台` : '机械设计管理平台'; }, { immediate: true });
watch(() => route.path, () => { open.value = false; pageTitle.value = ''; pageHome.value = null; });
/** 采集、处理和维护的管理页面 */
const collects = computed(() => Boolean(catalog.value?.collection) && can('manage'));
/** 从任务打开的专利仍算在那个任务所在的页；看不到任务的账号不算 */
const home = computed(() => (props.denied ? null : (collects.value ? jobIn(route.query) : null) ?? pageHome.value));
const nav = computed(() => home.value?.nav ?? route.meta.nav);

const parent = computed(() => (props.denied ? undefined : home.value?.back ?? route.meta.back ?? (route.meta.nav === 'kb' && route.path !== '/kb' ? '/kb' : undefined)));
/** 直接打开链接时没有上一页，回到上级 */
const back = () => (window.history.state?.back ? router.back() : router.push(parent.value ?? '/kb'));

watch([collects, () => route.fullPath, saves], () => { if (collects.value) void loadBadges(); }, { immediate: true });
const badge = (key: string) => (key in badges.value ? badges.value[key as keyof typeof badges.value] : 0);
const groups = computed(() => [
  ...(collects.value ? [{ name: '概览', items: [{ key: 'todo', name: '待办', icon: List }] }] : []),
  { name: '知识库', items: [{ key: 'kb', name: '目录', icon: Collection }, { key: 'knowledge', name: '设计知识', icon: Opportunity }] },
  ...(collects.value ? [{ name: '数据采集', items: [{ key: 'fetch', name: '专利抓取', icon: Download }, { key: 'upload', name: '文件上传', icon: Upload }] }, { name: '数据处理', items: [{ key: 'review', name: '待处理', icon: Bell }, { key: 'terms', name: '标准用语', icon: PriceTag }, { key: 'domains', name: '品类与部位', icon: Grid }] }] : []),
  ...(can('manage') ? [{ name: '维护与发布', items: [...(collects.value ? [{ key: 'coverage', name: '采集记录', icon: Location }, { key: 'register', name: '官方查册', icon: DocumentChecked }] : []), { key: 'reports', name: '处理报错', icon: Warning }, ...(collects.value ? [{ key: 'publish', name: '发布更新', icon: Promotion }, { key: 'history', name: '修改历史', icon: Clock }, { key: 'transfer', name: '记录文件', icon: Files }, { key: 'method', name: '处理方法', icon: Operation }] : [])] }] : []),
  { name: '系统', items: [...(collects.value ? [{ key: 'models', name: '大模型', icon: ChatDotSquare }] : []), { key: 'mcp', name: 'MCP 接入', icon: Connection }, ...(can('manage') ? [{ key: 'accounts', name: '账号', icon: User }] : [])] },
  { name: '设计项目', items: [{ key: '', name: '智能体设计', icon: Cpu }, { key: '', name: '独立审查', icon: Finished }, { key: '', name: '样机实测', icon: Lock }] },
]);

const changing = ref(false);
async function leave() {
  try {
    await logOut();
  } catch (e) {
    return void ElMessage.error((e as Error).message);
  }
  await router.replace('/');
}
</script>

<template>
  <div v-if="open" class="scrim" @click="open = false" />
  <aside :class="{ open }">
    <div class="logo"><i><ElIcon :size="18"><SetUp /></ElIcon></i>机械设计<span>管理平台</span></div>
    <nav aria-label="主导航">
      <section v-for="g in groups" :key="g.name">
        <button class="group" :aria-expanded="!folded.has(g.name)" @click="toggle(g.name)">{{ g.name }}</button>
        <template v-if="!folded.has(g.name)">
          <template v-for="i in g.items" :key="i.name">
            <RouterLink v-if="i.key" :to="`/${i.key}`" class="item" :class="{ active: nav === i.key }" :aria-current="nav === i.key ? 'page' : undefined">
              <ElIcon :size="18"><component :is="i.icon" /></ElIcon>{{ i.name }}<b v-if="badge(i.key)" class="badge tabular">{{ badge(i.key) }}</b>
            </RouterLink>
            <div v-else class="item off"><ElIcon :size="18"><component :is="i.icon" /></ElIcon>{{ i.name }}<span>未开放</span></div>
          </template>
        </template>
      </section>
    </nav>
  </aside>
  <div class="shell">
    <header>
      <button class="menu" aria-label="打开导航" @click="open = true"><ElIcon :size="20"><Menu /></ElIcon></button>
      <button v-if="parent" class="back text-link" @click="back">‹ 返回</button>
      <h1>{{ title }}</h1>
      <div id="page-search" />
      <ElDropdown v-if="user" trigger="click">
        <button class="user">{{ user.displayName }}<ElIcon><ArrowDown /></ElIcon></button>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem @click="changing = true">修改密码</ElDropdownItem>
            <ElDropdownItem @click="leave">退出登录</ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </header>
    <main><slot /></main>
    <PasswordDialog v-if="changing" @close="changing = false" />
  </div>
</template>

<style scoped>
aside { position: fixed; z-index: 30; inset: 0 auto 0 0; display: flex; width: 240px; flex-direction: column; border-right: 1px solid var(--color-border); background: var(--color-bg-base); }
.logo { display: flex; align-items: center; gap: 10px; min-height: 68px; padding: 15px 18px; border-bottom: 1px solid var(--color-bg-subtle); color: var(--color-text-heading); font-size: 18px; font-weight: 700; }
.logo i { display: grid; width: 32px; height: 32px; place-items: center; border-radius: var(--radius-card); color: var(--color-bg-base); background: var(--color-primary); }
.logo span { margin-left: auto; padding: 3px 7px; border: 1px solid var(--color-border); border-radius: var(--radius-tag); color: var(--color-text-secondary); font-size: var(--font-size-badge); font-weight: 400; }
nav { flex: 1; min-height: 0; padding: 12px 0; overflow: auto; }
nav section { margin-bottom: 4px; }
.group { display: flex; width: 100%; justify-content: space-between; padding: 8px 20px 4px; border: 0; color: var(--color-text-secondary); background: none; cursor: pointer; font-size: var(--font-size-badge); font-weight: 600; }
.group::after { content: "›"; transform: rotate(90deg); transition: transform .15s; }
.group[aria-expanded="false"]::after { transform: none; }
.item { display: flex; min-height: 38px; align-items: center; gap: 10px; margin: 1px 8px; padding: 8px 12px; border-radius: var(--radius-tag); color: var(--color-text-secondary); }
a.item:hover { color: var(--color-text-primary); background: var(--color-bg-subtle); text-decoration: none; }
a.item.active { color: var(--color-primary); background: var(--color-primary-light); font-weight: 500; }
#page-search { flex: none; }
#page-search:empty { display: none; }
.badge { min-width: 20px; margin-left: auto; padding: 1px 6px; border-radius: var(--radius-card); color: var(--color-warning-strong); background: var(--color-warning-light); font-size: var(--font-size-badge); font-weight: 500; text-align: center; }
.off { color: var(--color-text-muted); }
.off span { margin-left: auto; font-size: var(--font-size-badge); }
.shell { min-width: 0; margin-left: 240px; }
header { position: sticky; z-index: 20; top: 0; display: flex; min-height: 52px; align-items: center; gap: 12px; padding: 0 20px; border-bottom: 1px solid var(--color-border); background: var(--color-bg-base); }
.back { flex: none; padding: 4px 12px 4px 0; border-right: 1px solid var(--color-border); }
h1 { min-width: 0; flex: 1; margin: 0; overflow: hidden; color: var(--color-text-heading); font-size: var(--font-size-header); font-weight: 700; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
.user { display: flex; max-width: 180px; align-items: center; gap: 6px; padding: 4px 0; border: 0; color: inherit; background: none; cursor: pointer; white-space: nowrap; }
.menu { display: none; padding: 4px; border: 0; color: inherit; background: none; cursor: pointer; }
main { padding: 10px 14px 60px; }
.scrim { position: fixed; z-index: 25; inset: 0; background: color-mix(in srgb, var(--color-text-heading) 50%, transparent); }
@media (max-width: 820px) {
  aside { visibility: hidden; transform: translateX(-100%); transition: transform .18s, visibility .18s; }
  aside.open { visibility: visible; transform: none; }
  .shell { margin-left: 0; }
  .menu { display: block; }
  header { flex-wrap: wrap; padding: 0 14px; }
  #page-search { width: 100%; padding-bottom: 10px; order: 1; }
}
</style>
