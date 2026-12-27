import { z } from 'zod';

/** 门户账号的三种角色；工程师就是普通账号 */
export const ROLES = ['platform_lead', 'rd_lead', 'engineer'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_NAME: Record<Role, string> = { platform_lead: '平台负责人', rd_lead: '研发负责人', engineer: '工程师' };

/** 各项权限归哪些角色。接口和页面都按这里判断，新接口只声明需要哪项权限 */
export const PERMISSIONS = {
  /** 查看知识库、管理自己的登录 */
  view: ROLES,
  /** 报告错误 */
  report: ROLES,
  /** 登记本公司查册 */
  check: ['rd_lead'],
  /** 停用和恢复设计知识；审定失效模式、设计基线和结构方案 */
  approve: ['rd_lead'],
  /** 采集、处理、维护、大模型和账号 */
  manage: ['platform_lead'],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role, permission: Permission) => (PERMISSIONS[permission] as readonly Role[]).includes(role);

const Password = z.string('请填写密码').min(8, '密码至少 8 位').max(128, '密码最多 128 位');

/** 登录时只要求填写，不提示账号或密码的格式 */
export const LoginInput = z.strictObject({
  username: z.string('请填写账号').trim().toLowerCase().min(1, '请填写账号').max(200, '账号或密码不正确'),
  password: z.string('请填写密码').min(1, '请填写密码').max(200, '账号或密码不正确'),
});
export type LoginInput = z.infer<typeof LoginInput>;

export const AccountCreate = z.strictObject({
  username: z.string('请填写账号').trim().toLowerCase().min(1, '请填写账号').regex(/^[a-z0-9][a-z0-9._-]{0,31}$/, '账号只能用字母、数字和 . _ -，以字母或数字开头，最多 32 位'),
  displayName: z.string('请填写姓名').trim().min(1, '请填写姓名').max(50, '姓名最多 50 个字'),
  role: z.enum(ROLES, '请选择角色'),
  password: Password,
});
export type AccountCreate = z.infer<typeof AccountCreate>;

/** 新装系统的初始化码：去掉分隔和大小写，容易看错的字母按数字算 */
export const SetupCode = z.string('请填写初始化码').trim().min(1, '请填写初始化码').max(100, '初始化码不正确').transform((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'));
/** 首次配置时建的平台负责人账号，姓名可以不填 */
export const FirstAccount = z.strictObject({ code: SetupCode, username: AccountCreate.shape.username, displayName: z.string().trim().max(50, '姓名最多 50 个字').default(''), password: Password });
export type FirstAccount = z.output<typeof FirstAccount>;

export const AccountState = z.strictObject({ enabled: z.boolean('请选择启用或停用') });
export const PasswordReset = z.strictObject({ password: Password });
export const PasswordChange = z.strictObject({ current: LoginInput.shape.password, password: Password });
export type PasswordChange = z.infer<typeof PasswordChange>;
