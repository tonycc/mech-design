<script setup lang="ts">
import { PAGE_SIZE } from '@mech-design/shared/page';
import { ref } from 'vue';

/** 放在列表下方，只有一页时不显示 */
const props = defineProps<{ pages: { total: number; page: number; size?: number; show: (page: number) => unknown } }>();
const bar = ref<HTMLElement>();
/** 顶栏的高度 */
const TOP = 62;
function change(page: number) {
  // 换页后从列表开头看起
  const list = bar.value?.closest('.content-panel') ?? bar.value?.closest('.ops-page');
  const top = list?.getBoundingClientRect().top ?? TOP;
  if (top < TOP) window.scrollBy({ top: top - TOP });
  props.pages.show(page);
}
</script>

<template>
  <nav v-if="pages.total > (pages.size ?? PAGE_SIZE)" ref="bar" class="pages" aria-label="分页">
    <span class="muted tabular">共 {{ pages.total }} 条</span>
    <ElPagination layout="prev, pager, next" :pager-count="5" :page-size="pages.size ?? PAGE_SIZE" :total="pages.total" :current-page="pages.page" @current-change="change" />
  </nav>
</template>

<style scoped>
.pages { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 12px; padding: 8px; }
.content-panel > .pages { border-top: 1px solid var(--color-border); }
</style>
