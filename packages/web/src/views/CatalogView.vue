<script setup lang="ts">
import { wikiSlug } from '@mech-design/shared/wiki';
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import SearchBar from '../components/SearchBar.vue';
import UnsettledChecks from '../components/UnsettledChecks.vue';
import { KNOWLEDGE_KIND } from '../lib/labels.ts';
import { can } from '../lib/session.ts';
import { catalog, domains } from '../lib/state.ts';

const router = useRouter();
const search = (q: string) => { if (q) void router.push({ path: '/search', query: { q } }); };
const counts = computed(() => new Map(catalog.value!.knowledge.map((k) => [k.kind as string, k.n])));
/** 只有平台负责人能看到，服务端对其他角色不给 */
const stale = computed(() => new Set(catalog.value!.stale));
</script>

<template>
  <div class="ops-page">
    <SearchBar label="搜索知识库" @search="search" />
    <UnsettledChecks v-if="can('check')" />
    <section class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">按部位</h2></div>
      <template v-for="d in domains" :key="d.id">
        <div class="panel-group">{{ d.name }}</div>
        <div v-for="s in d.slots" :key="s.id" class="panel-item"><RouterLink :to="`/slot/${d.id}/${s.id}`">{{ s.name }}</RouterLink><span v-if="stale.has(wikiSlug('slot', d.id, s.id))" class="muted">　已过期</span></div>
      </template>
    </section>
    <section class="content-panel content-panel--flush">
      <div class="panel-header"><h2 class="panel-title">专利</h2></div>
      <div class="panel-item"><RouterLink to="/status">各国法律状态</RouterLink><span v-if="domains.some((d) => stale.has(wikiSlug('status', d.id, d.id)))" class="muted">　已过期</span></div>
      <div class="panel-item"><RouterLink to="/patents">按部位和地区列出</RouterLink></div>
      <div class="panel-item"><RouterLink to="/patents/expired">已确认失效</RouterLink></div>
      <template v-for="d in catalog!.domains.filter((x) => x.families.length)" :key="d.id">
        <div class="panel-group">{{ d.name }}</div>
        <div v-for="f in d.families" :key="f.familyId" class="panel-item"><RouterLink :to="`/family/${encodeURIComponent(f.familyId)}`">{{ f.title }}</RouterLink><span v-if="stale.has(wikiSlug('source', d.id, f.familyId))" class="muted">　已过期</span></div>
      </template>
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
