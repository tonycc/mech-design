import type { Api } from '@mech-design/server';
import { ref, shallowRef, type Ref, watch } from 'vue';
import { expire, expired, logins, user } from './session.ts';

export type { Api };
/** 去掉 undefined 的查询参数；数组用逗号连接 */
type Query = Record<string, string | string[] | undefined>;

export function fetchApi<T>(path: string, query: Query = {}, signal?: AbortSignal): Promise<T> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, Array.isArray(v) ? v.join(',') : v);
  return send<T>(`${path}?${params}`, signal ? { signal } : {}, '读取失败');
}

/** 每保存成功一次加一；菜单旁的数字跟着重读 */
export const saves = ref(0);

export async function saveApi<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<T> {
  const result = await send<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, '保存失败');
  // 登录和退出不算
  if (!OWN.test(path)) saves.value += 1;
  return result;
}

/** 加一后，正在显示的内容都重新读取；改动会影响多处内容时用 */
export const revision = ref(0);

/** 没有登录，或登录已失效 */
export class SignedOut extends Error {}
/** 这几个接口的 401 由调用的地方自己处理 */
const OWN = /^(?:login|logout|session)(?:\?|$)/;

/** 等到重新登录；换了账号也算，原来的页面这时已经卸载 */
const signedInAgain = () => new Promise<void>((resolve) => {
  const stop = watch([expired, user], () => {
    if (expired.value) return;
    stop();
    resolve();
  }, { flush: 'sync' });
});

async function send<T>(path: string, init: RequestInit, failure: string): Promise<T> {
  const asked = logins.value;
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, init);
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new Error('连不上门户服务，请确认启动窗口还开着');
  }
  const body = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (response.status === 401) {
    if (OWN.test(path)) throw new SignedOut(body.message ?? failure);
    if (asked === logins.value) expire();
    // 读取的，重新登录后接着读；写入的，由使用者自己再点一次
    if (!init.method) {
      if (expired.value) await signedInAgain();
      if (user.value && !init.signal?.aborted) return send<T>(path, init, failure);
    }
    throw new SignedOut('登录已失效，刚才的操作没有执行，请重试');
  }
  if (!response.ok) throw new Error(body.message ?? failure);
  return body;
}

/** 让浏览器把返回的文件存到这台电脑。name 是文件名 */
export async function download(path: string, name: string): Promise<void> {
  const asked = logins.value;
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, { method: 'POST' });
  } catch {
    throw new Error('连不上门户服务，请确认启动窗口还开着');
  }
  if (!response.ok) {
    if (response.status === 401 && asked === logins.value) expire();
    throw new Error(response.status === 401 ? '登录已失效，刚才的操作没有执行，请重试' : (((await response.json().catch(() => ({}))) as { message?: string }).message ?? '下载失败'));
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await response.blob());
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** 条件变化时重新读取。返回 null 表示现在不用读；先前没读完的请求作废，免得旧结果盖住新结果 */
export function useApi<T>(request: () => { path: string; query?: Query } | null) {
  const data = shallowRef<T | null>(null) as Ref<T | null>;
  /** 现有数据是按哪些国家读取的；刚加的国家读完之前不能说“没有查到专利” */
  const answered = shallowRef<string[]>([]);
  const error = ref('');
  const loading = ref(false);
  let current: AbortController | undefined;
  const load = async () => {
    current?.abort();
    const asked = request();
    error.value = '';
    if (!asked) {
      data.value = null;
      loading.value = false;
      return;
    }
    const mine = (current = new AbortController());
    loading.value = true;
    try {
      const result = await fetchApi<T>(asked.path, asked.query, mine.signal);
      if (mine === current) {
        data.value = result;
        answered.value = [asked.query?.countries ?? []].flat();
      }
    } catch (e) {
      if (mine !== current || mine.signal.aborted) return;
      data.value = null;
      error.value = (e as Error).message;
    } finally {
      if (mine === current) loading.value = false;
    }
  };
  watch([() => JSON.stringify(request()), revision], load, { immediate: true });
  return { data, answered, error, loading, reload: load };
}
