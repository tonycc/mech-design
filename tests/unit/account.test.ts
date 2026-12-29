import { expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../packages/server/src/db/password.ts';
import { limitTries } from '../../packages/server/src/http/auth.ts';
import { can, type Permission, ROLES } from '@mech-design/shared';

it('各角色的权限', () => {
  const table: Record<Permission, string[]> = {
    view: ['platform_lead', 'rd_lead', 'engineer'], report: ['platform_lead', 'rd_lead', 'engineer'], check: ['rd_lead'], disable: ['rd_lead'], manage: ['platform_lead'],
  };
  for (const [permission, roles] of Object.entries(table)) expect(ROLES.filter((r) => can(r, permission as Permission)), permission).toEqual(roles);
});

it('同一个密码每次的校验值不同，都能核对；密码不对或校验值格式不对时不通过', async () => {
  const [a, b] = [await hashPassword('示例密码-1'), await hashPassword('示例密码-1')];
  expect(a).not.toBe(b);
  expect(a).not.toContain('示例');
  expect([await verifyPassword('示例密码-1', a), await verifyPassword('示例密码-1', b)]).toEqual([true, true]);
  for (const saved of [undefined, '示例密码-1', a.replace(/\$[^$]+$/, '$AAAA')]) expect(await verifyPassword('示例密码-1', saved)).toBe(false);
  expect(await verifyPassword('示例密码-2', a)).toBe(false);
  // 每次核对都故意算得慢，机器忙时要多等
}, 30_000);

it('连续错 5 次后等 1 分钟；中间成功一次就重新计', async () => {
  let now = 0;
  const attempt = limitTries(() => now);
  const bad = () => attempt('a', () => Promise.reject(new Error('密码不对')));
  for (let i = 0; i < 4; i++) await expect(bad()).rejects.toThrow('密码不对');
  await attempt('a', async () => {});
  for (let i = 0; i < 5; i++) await expect(bad()).rejects.toThrow('密码不对');
  await expect(attempt('a', async () => {})).rejects.toMatchObject({ statusCode: 429 });
  now = 59_999;
  await expect(bad()).rejects.toMatchObject({ statusCode: 429 });
  now = 60_000;
  await attempt('a', async () => {});
});

it('固定时段的，后面又试也不延长', async () => {
  let now = 0;
  const attempt = limitTries(() => now, { max: 2, fixed: true });
  const bad = () => attempt('a', () => Promise.reject(new Error('密码不对')));
  await expect(bad()).rejects.toThrow('密码不对');
  now = 59_000;
  await expect(bad()).rejects.toThrow('密码不对');
  await expect(bad()).rejects.toMatchObject({ statusCode: 429 });
  now = 60_000;
  await attempt('a', async () => {});
});
