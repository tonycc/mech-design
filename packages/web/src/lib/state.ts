import { computed, reactive, ref, watch } from 'vue';
import { type Api, fetchApi, saveApi, SignedOut } from './api.ts';
import { ALL_COUNTRIES } from './labels.ts';
import { enter, expire, expired, user } from './session.ts';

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
/** 新装的系统还没有配置完时停在哪一步；undefined 表示还没有问过服务端 */
export const setupStep = ref<Api['setup']['step'] | undefined>();
export const sessionError = ref('');
/** 只认最后一次问到的结果 */
let asked = 0;
/** 问服务端现在是哪个账号；第一次打开时连不上的，写明原因 */
export async function loadSession() {
  const mine = ++asked;
  sessionError.value = '';
  try {
    // 配置完就不会再变；没配完的可能已在别的标签页往下配
    if (setupStep.value !== 'done') setupStep.value = (await fetchApi<Api['setup']>('setup')).step;
    const now = await fetchApi<Api['session']>('session');
    if (mine === asked) enter(now);
  } catch (e) {
    if (mine !== asked) return;
    if (e instanceof SignedOut) expire();
    else if (user.value === undefined) sessionError.value = (e as Error).message;
  }
}
/** 同一浏览器的标签页共用登录，一个登录或退出后，其他的重新核对 */
const tabs = new BroadcastChannel('mech-design:session');
tabs.onmessage = () => void loadSession();

export async function logIn(username: string, password: string) {
  const now = await saveApi<Api['session']>('POST', 'login', { username, password });
  asked += 1;
  enter(now);
  tabs.postMessage('login');
}
/** 用初始化码建第一个账号，建好就登录 */
export async function createFirstAccount(input: { code: string; username: string; displayName: string; password: string }) {
  const now = await saveApi<Api['session']>('POST', 'setup/account', input);
  asked += 1;
  setupStep.value = 'models';
  enter(now);
  tabs.postMessage('login');
}
export async function logOut() {
  try {
    await saveApi('POST', 'logout', {});
  } catch (e) {
    // 登录已经失效的，也算退出了
    if (!(e instanceof SignedOut)) throw e;
  }
  asked += 1;
  user.value = null;
  expired.value = false;
  tabs.postMessage('logout');
}
// 换账号后重新读取，不留下前一个账号的内容
watch(user, (now) => {
  catalog.value = null;
  if (now) void loadCatalog();
});

/** 有部位的品类；通用部分没有部位 */
export const domains = computed(() => catalog.value?.domains.filter((d) => d.slots.length) ?? []);
export const domainName = (id: string) => catalog.value?.domains.find((d) => d.id === id)?.name ?? id;
/** 全部品类，含通用 */
export const allDomains = computed(() => catalog.value?.domains ?? []);
export const concreteDomains = computed(() => allDomains.value.filter((d) => d.id !== 'common'));
export const slotsOf = (domain: string) => allDomains.value.find((d) => d.id === domain)?.slots ?? [];
export const slotName = (domain: string, slot: string) => catalog.value?.domains.find((d) => d.id === domain)?.slots.find((s) => s.id === slot)?.name ?? slot;
const termOf = (id: string) => catalog.value?.domains.flatMap((d) => d.terms).find((t) => t.id === id);
export const shortTerm = (id: string) => termOf(id)?.shortName ?? id;
/** 有人确认过，不只是模型取的名称 */
export const isConfirmed = (id: string) => termOf(id)?.confirmed ?? true;

/** 内容决定的顶栏标题；换页时清空 */
export const pageTitle = ref('');
/** 内容决定的菜单和返回：任务归哪一页，要读到任务才知道；换页时清空 */
export const pageHome = ref<{ nav: string; back: string } | null>(null);

/** 菜单旁的数字；只有平台负责人读 */
export const badges = ref<Partial<Api['badges']>>({});
let badgesAsked = 0;
export async function loadBadges() {
  const mine = ++badgesAsked;
  // 只是提示，读不到时不打断操作
  const read = await fetchApi<Api['badges']>('badges').catch(() => ({}));
  if (mine === badgesAsked) badges.value = read;
}
