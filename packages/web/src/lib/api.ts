import type { Api } from '@mech-design/server';
import { ref, shallowRef, type Ref, watch } from 'vue';
import { expire, user } from './session.ts';

export type { Api };
/** 去掉 undefined 的查询参数；数组用逗号连接 */
type Query = Record<string, string | string[] | undefined>;

export function fetchApi<T>(path: string, query: Query = {}, signal?: AbortSignal): Promise<T> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, Array.isArray(v) ? v.join(',') : v);
  return send<T>(`${path}?${params}`, signal ? { signal } : {}, '读取失败');
}

export function saveApi<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<T> {
  return send<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, '保存失败');
}

async function send<T>(path: string, init: RequestInit, failure: string): Promise<T> {
  const asked = user.value;
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, init);
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new Error('连不上门户服务，请确认启动窗口还开着');
  }
  const body = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (response.status === 401) expire(asked);
  if (!response.ok) throw new Error(body.message ?? failure);
  return body;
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
  watch(() => JSON.stringify(request()), load, { immediate: true });
  return { data, answered, error, loading, reload: load };
}
