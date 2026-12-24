import { can as roleCan, type Permission } from '@mech-design/shared/account';
import { ref } from 'vue';
import type { Api } from './api.ts';

export type User = Api['session'];
/** 页面正在用的账号；undefined 表示还没有问过服务端，null 表示没有登录 */
export const user = ref<User | null | undefined>();
/** 登录已失效，等着重新登录。页面保留，已填的内容不丢 */
export const expired = ref(false);
/** 每次登录加一，用来认出登录前发出的旧请求 */
export const logins = ref(0);
/** 只决定页面显示什么，能不能做由服务端判断 */
export const can = (permission: Permission) => Boolean(user.value && roleCan(user.value.role, permission));

/** 服务端说登录无效 */
export function expire() {
  if (user.value) expired.value = true;
  else user.value = null;
}
/** 服务端给出了现在的账号。还是原来的账号时不动页面；换了账号才换掉 user，页面随之重新加载 */
export function enter(now: User) {
  const same = user.value && (['id', 'role', 'displayName'] as const).every((k) => user.value![k] === now[k]);
  if (same && !expired.value) return;
  logins.value += 1;
  expired.value = false;
  if (!same) user.value = now;
}
