import { computed, reactive, ref, watch } from 'vue';
import { type Api, fetchApi, saveApi } from './api.ts';
import { ALL_COUNTRIES } from './labels.ts';
import { user } from './session.ts';

/** 生产地、销售地和正在看的部位，记在这台电脑的浏览器里；没选过时为空，由使用者先选 */
interface Scope {
  make: string[];
  sell: string[];
  domain: string;
  slot: string;
}
const KEY = 'mech-design:scope';
const known = new Set<string>(ALL_COUNTRIES);
function saved(): Scope {
  const empty: Scope = { make: [], sell: [], domain: '', slot: '' };
  try {
    const value = { ...empty, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Scope>) };
    const valid = (list: unknown) => (Array.isArray(list) ? list.filter((c): c is string => known.has(c as string)) : []);
    return { make: valid(value.make), sell: valid(value.sell), domain: String(value.domain), slot: String(value.slot) };
  } catch {
    return empty;
  }
}
export const scope = reactive<Scope>(saved());
watch(scope, () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(scope));
  } catch {
    // 浏览器不允许保存时，只在这次打开期间有效
  }
});
export const places = computed(() => [...new Set([...scope.make, ...scope.sell])]);
/** 打开页面时还没选过地区，就在这一页给出选择；选了第一个之后仍保留，好接着选 */
export const startsEmpty = () => !places.value.length;

export const catalog = ref<Api['catalog'] | null>(null);
export const catalogError = ref('');
export async function loadCatalog() {
  catalogError.value = '';
  try {
    catalog.value = await fetchApi<Api['catalog']>('catalog');
  } catch (e) {
    catalogError.value = (e as Error).message;
  }
}
/** 问服务端现在是哪个账号；没有登录时 user 变为 null，连不上时写明原因 */
export const sessionError = ref('');
export async function loadSession() {
  sessionError.value = '';
  try {
    user.value = await fetchApi<Api['session']>('session');
  } catch (e) {
    if (user.value === undefined) sessionError.value = (e as Error).message;
  }
}
export async function logIn(username: string, password: string) {
  user.value = await saveApi<Api['session']>('POST', 'login', { username, password });
}
export async function logOut() {
  await saveApi('POST', 'logout', {});
  user.value = null;
}
// 换账号后重新读取，不留下前一个账号的内容
watch(user, (now) => {
  catalog.value = null;
  if (now) void loadCatalog();
});

/** 有部位的品类；通用部分没有部位 */
export const domains = computed(() => catalog.value?.domains.filter((d) => d.slots.length) ?? []);
export const domainName = (id: string) => catalog.value?.domains.find((d) => d.id === id)?.name ?? id;
export const slotName = (domain: string, slot: string) => catalog.value?.domains.find((d) => d.id === domain)?.slots.find((s) => s.id === slot)?.name ?? slot;
const termOf = (id: string) => catalog.value?.domains.flatMap((d) => d.terms).find((t) => t.id === id);
export const shortTerm = (id: string) => termOf(id)?.shortName ?? id;
export const isCandidate = (id: string) => termOf(id)?.candidate ?? false;

/** 内容决定的顶栏标题；换页时清空 */
export const pageTitle = ref('');
