<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import SearchBar from '../components/SearchBar.vue';
import UnsettledChecks from '../components/UnsettledChecks.vue';
import ListPages from '../components/ListPages.vue';
import { KNOWLEDGE_KIND } from '../lib/labels.ts';
import { can } from '../lib/session.ts';
import { catalog, domains } from '../lib/state.ts';
import { groupRows, usePages } from '../lib/pages.ts';

const router = useRouter();
const search = (q: string) => { if (q) void router.push({ path: '/search', query: { q } }); };
const paged = usePages(() => catalog.value!.domains.flatMap((d) => d.families.map((family) => ({ domain: d.id, name: d.name, family }))));
const groups = computed(() => groupRows(paged.rows, (r) => r.domain).map(({ key, rows }) => ({ id: key, name: rows[0]!.name, families: rows.map((r) => r.family) })));
const counts = computed(() => new Map(catalog.value!.knowledge.map((k) => [k.kind as string, k.n])));
</script>

<template>
  <div class="ops-page">
    <Teleport defer to="#page-search"><SearchBar label="搜索知识库" @search="search" /></Teleport>
    <UnsettledChecks v-if="can('check')" />
    <section class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">按部位</h2></div>
      <template v-for="d in domains" :key="d.id">
        <div class="panel-group">{{ d.name }}</div>
        <div v-for="s in d.slots" :key="s.id" class="panel-item"><RouterLink :to="`/slot/${d.id}/${s.id}`">{{ s.name }}</RouterLink></div>
      </template>
    </section>
    <section class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">专利</h2></div>
      <div class="panel-item"><RouterLink to="/status">各国法律状态</RouterLink></div>
      <div class="panel-item"><RouterLink to="/patents">按部位和地区列出</RouterLink></div>
      <div class="panel-item"><RouterLink to="/patents/expired">已确认失效</RouterLink></div>
      <template v-for="d in groups" :key="d.id">
        <div class="panel-group">{{ d.name }}</div>
        <div v-for="f in d.families" :key="f.familyId" class="panel-item"><RouterLink :to="`/family/${encodeURIComponent(f.familyId)}`">{{ f.title }}</RouterLink></div>
      </template>
      <ListPages :pages="paged" />
    </section>
    <section class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">设计知识</h2></div>
      <div class="panel-item"><RouterLink to="/failures">查故障</RouterLink></div>
      <div v-for="(name, kind) in KNOWLEDGE_KIND" :key="kind" class="panel-item">
        <RouterLink v-if="counts.get(kind)" :to="`/knowledge/${kind}`">{{ name }}（{{ counts.get(kind) }}）</RouterLink>
        <span v-else class="muted">{{ name }}　{{ counts.has(kind) ? '已停用' : '未录入' }}</span>
      </div>
    </section>
    <p class="page-note">未经专利代理人审核，外观设计未筛查</p>
  </div>
</template>
