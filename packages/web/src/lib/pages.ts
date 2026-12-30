// 一次读全的列表在页面上分页；接口已经分好页的只用 wantedPage 和 toPage

import { PAGE_SIZE, pageOf } from '@mech-design/shared/page';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

/** 一条占一大块的，如一个家族一张表，每页少列一些 */
export const GROUPS_PER_PAGE = 10;

/** at 是要定位的那一条的序号，没有写明页码时打开它所在的页 */
export function pickPage<T>(items: T[], wanted?: string, at = -1, size = PAGE_SIZE) {
  const page = pageOf(items.length, wanted ?? Math.floor(at / size) + 1, size);
  return { total: items.length, page, size, rows: items.slice((page - 1) * size, page * size) };
}

/** 连着的同一组合在一起；分页以后，一组可能分在两页 */
export function groupRows<T>(rows: T[], keyOf: (row: T) => string): { key: string; rows: T[] }[] {
  const groups: { key: string; rows: T[] }[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    if (groups.at(-1)?.key === key) groups.at(-1)!.rows.push(row);
    else groups.push({ key, rows: [row] });
  }
  return groups;
}

/** 地址里的页码；换页不另记一步。一页里有几个列表时各用一个名称 */
export function useWantedPage(name = 'page') {
  const route = useRoute();
  const router = useRouter();
  const wanted = computed(() => (typeof route.query[name] === 'string' ? (route.query[name] as string) : undefined));
  const show = (page: number) => router.replace({ path: route.path, query: { ...route.query, [name]: String(page) } });
  return { wanted, show };
}

interface Options<T> {
  name?: string;
  size?: number;
  /** 从别处点进来要看的那一条 */
  at?: (item: T) => boolean;
  /** 不在地址里的条件，变了就回到第一页 */
  reset?: () => unknown;
  /** 页码不写进地址：内容刷新后就没有了 */
  local?: boolean;
}
export function usePages<T>(items: () => T[], { name, size, at, reset, local }: Options<T> = {}) {
  const address = local ? null : useWantedPage(name);
  const own = ref<string>();
  const wanted = computed(() => (address ? address.wanted.value : own.value));
  const show = (page: number) => {
    if (address) void address.show(page);
    else own.value = String(page);
  };
  const shown = computed(() => pickPage(items(), wanted.value, at && wanted.value === undefined ? items().findIndex(at) : -1, size));
  // 定位到后面几页的，把页码记下来，处理完那一条以后仍留在这一页
  if (at) watch(shown, (s) => { if (wanted.value === undefined && s.page > 1) show(s.page); }, { immediate: true });
  if (reset) watch(() => JSON.stringify(reset()), () => { if (wanted.value !== undefined) show(1); });
  return reactive({ rows: computed(() => shown.value.rows), total: computed(() => shown.value.total), page: computed(() => shown.value.page), size: computed(() => shown.value.size), show });
}
