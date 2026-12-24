import { can as roleCan, type Permission } from '@mech-design/shared/account';
import { ref } from 'vue';
import type { Api } from './api.ts';

export type User = Api['session'];
/** 当前账号；undefined 表示还没有问过服务端，null 表示没有登录 */
export const user = ref<User | null | undefined>();
/** 只决定页面显示什么，能不能做由服务端判断 */
export const can = (permission: Permission) => Boolean(user.value && roleCan(user.value.role, permission));

/** 服务端说没有登录时回到登录页，地址不变，登录后还是原来的页面。asked 是发出请求时的账号：重新登录后才返回的旧请求不算 */
export function expire(asked: User | null | undefined) {
  if (user.value === asked) user.value = null;
}
