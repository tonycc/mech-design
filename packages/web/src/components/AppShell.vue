<script setup lang="ts">
import { ChatDotSquare, Collection, Connection, Cpu, Coin, Finished, List, Lock, Menu, SetUp, Operation, Opportunity, PriceTag, Timer, Upload } from '@element-plus/icons-vue';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { catalog, pageTitle } from '../lib/state.ts';

const route = useRoute();
const router = useRouter();
const open = ref(false);
const folded = reactive(new Set<string>());
const toggle = (name: string) => (folded.has(name) ? folded.delete(name) : folded.add(name));
const title = computed(() => route.meta.title ?? pageTitle.value);
watch(title, (t) => { document.title = t ? `${t} · 机械设计管理平台` : '机械设计管理平台'; }, { immediate: true });
watch(() => route.path, () => { open.value = false; pageTitle.value = ''; });

const parent = computed(() => route.meta.back ?? (route.meta.nav === 'kb' && route.path !== '/kb' ? '/kb' : undefined));
/** 直接打开链接时没有上一页，回到上级 */
const back = () => (window.history.state?.back ? router.back() : router.push(parent.value ?? '/kb'));

const groups = computed(() => [
  ...(catalog.value?.collection ? [{ name: '概览', items: [{ key: 'todo', name: '待办', icon: List }] }] : []),
  { name: '知识库', items: [{ key: 'kb', name: '目录', icon: Collection }, { key: 'knowledge', name: '设计知识', icon: Opportunity }] },
  ...(catalog.value?.collection ? [{ name: '数据采集', items: [{ key: 'sources', name: '数据源', icon: Coin }, { key: 'upload', name: '上传与导入', icon: Upload }, { key: 'jobs', name: '任务', icon: Timer }] }, { name: '数据处理', items: [{ key: 'method', name: '处理方法', icon: Operation }, { key: 'terms', name: '标准用语', icon: PriceTag }] }] : []),
  { name: '系统', items: [...(catalog.value?.collection ? [{ key: 'models', name: '大模型', icon: ChatDotSquare }] : []), { key: '', name: 'MCP 接入', icon: Connection }] },
  { name: '设计项目', items: [{ key: '', name: '智能体设计', icon: Cpu }, { key: '', name: '独立审查', icon: Finished }, { key: '', name: '样机实测', icon: Lock }] },
]);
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
            <RouterLink v-if="i.key" :to="`/${i.key}`" class="item" :class="{ active: route.meta.nav === i.key }" :aria-current="route.meta.nav === i.key ? 'page' : undefined">
              <ElIcon :size="18"><component :is="i.icon" /></ElIcon>{{ i.name }}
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
    </header>
    <main><slot /></main>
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
.off { color: var(--color-text-muted); }
.off span { margin-left: auto; font-size: var(--font-size-badge); }
.shell { min-width: 0; margin-left: 240px; }
header { position: sticky; z-index: 20; top: 0; display: flex; min-height: 52px; align-items: center; gap: 12px; padding: 0 20px; border-bottom: 1px solid var(--color-border); background: var(--color-bg-base); }
.back { flex: none; padding: 4px 12px 4px 0; border-right: 1px solid var(--color-border); }
h1 { min-width: 0; flex: 1; margin: 0; overflow: hidden; color: var(--color-text-heading); font-size: var(--font-size-header); font-weight: 700; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
.menu { display: none; padding: 4px; border: 0; color: inherit; background: none; cursor: pointer; }
main { padding: 10px 14px 60px; }
.scrim { position: fixed; z-index: 25; inset: 0; background: color-mix(in srgb, var(--color-text-heading) 50%, transparent); }
@media (max-width: 820px) {
  aside { visibility: hidden; transform: translateX(-100%); transition: transform .18s, visibility .18s; }
  aside.open { visibility: visible; transform: none; }
  .shell { margin-left: 0; }
  .menu { display: block; }
  header { padding: 0 14px; }
}
</style>
