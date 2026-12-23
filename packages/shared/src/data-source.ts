import { z } from 'zod';

export const SOURCE_KINDS = ['patent', 'paper', 'standard_manual', 'vendor'] as const;
export const SOURCE_USES = ['search', 'fetch', 'check', 'register'] as const;
export const SOURCE_METHODS = ['by_number', 'api', 'import_list', 'upload', 'link_only'] as const;
export const SOURCE_STATES = ['to_confirm', 'enabled', 'disabled'] as const;
/** 能由程序自动取原文的获取方式 */
const FETCH_METHODS: readonly string[] = ['by_number', 'api'];

const SECRET_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'auth', 'authorization', 'sig', 'signature', 'credential', 'credentials', 'jwt']);
/** 连写的密钥参数，如 apikey、authkey；不能只看结尾，否则会误伤 monkey */
const SECRET_COMPOUND = /^(?:api|app|auth|access|service|consumer|subscription|client|secret|private|user|session|refresh|bearer|id)(?:key|token|secret)$/;
/** 与 key 连用时不是密钥的词，如 sort_key */
const PLAIN_KEY = new Set(['sort', 'order', 'group', 'search', 'publication']);
/** 按整词判断，免得把 keyword、author、design 当成密钥 */
function namesSecret(param: string): boolean {
  const words = param.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.some((word, i) => SECRET_WORDS.has(word) || SECRET_COMPOUND.test(word) || (word === 'key' && !PLAIN_KEY.has(words[i - 1] ?? '')));
}
/** 锚点里只有“名=值”才是参数，#key-features 这类是页内位置 */
const hashParams = (hash: string) => hash.split(/[#?&]/).filter((part) => part.includes('=')).flatMap((part) => [...new URLSearchParams(part).keys()]);

/** 地址会显示在页面上，不能带密钥。返回不合格的原因，不带上地址原文 */
function addressProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return '地址不完整，须以 http:// 或 https:// 开头';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '地址须以 http:// 或 https:// 开头';
  if (url.username || url.password) return '地址里不能带账号和密码';
  const names = [...url.searchParams.keys(), ...hashParams(url.hash)];
  if (names.some(namesSecret)) return '地址里不能带密钥，请把密钥放到服务端环境变量';
  return null;
}

const singleLine = (label: string, max: number) =>
  z.string(`没有填写${label}`).trim().max(max, `${label}最多 ${max} 个字`).regex(/^\P{Cc}*$/u, `${label}里有不能保存的控制字符`);

/** 新增和修改数据源时填写的内容 */
export const DataSourceInput = z
  .strictObject({
    name: singleLine('名称', 60).min(1, '没有填写名称'),
    kind: z.enum(SOURCE_KINDS, '没有选择内容'),
    region: singleLine('地区', 60),
    url: singleLine('地址', 500).superRefine((value, ctx) => {
      const problem = value && addressProblem(value);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    }),
    uses: z.array(z.enum(SOURCE_USES, '用途不正确')).min(1, '至少选一项用途').transform((list) => SOURCE_USES.filter((u) => list.includes(u))),
    method: z.enum(SOURCE_METHODS, '没有选择获取方式'),
    /** 每件间隔，单位秒 */
    intervalSeconds: z.int('间隔须为整数').min(1, '间隔至少 1 秒').max(86_400, '间隔最多 86400 秒').nullable(),
    retries: z.int('重试次数须为整数').min(0, '重试次数为 0 到 10').max(10, '重试次数为 0 到 10').nullable(),
    /** 只存环境变量的名称。限定前缀，免得指到数据库密码等其他变量 */
    keyVariable: z.string().trim().max(100, '变量名最多 100 个字').regex(/^SOURCE_KEY_[A-Z0-9_]+$/, '填变量名，不填密钥；格式为 SOURCE_KEY_ 加大写字母、数字或下划线').nullable(),
    state: z.enum(SOURCE_STATES, '没有选择状态'),
  })
  .superRefine((s, ctx) => {
    const need = (path: keyof typeof s, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (s.keyVariable !== null && s.method !== 'api') need('keyVariable', '只有接口调取才填密钥变量');
    if (!s.uses.includes('fetch')) return;
    if (!FETCH_METHODS.includes(s.method)) need('method', '用于抓取时，获取方式须为按编号抓取或接口调取');
    if (!s.url) need('url', '用于抓取时须填写地址');
    if (s.intervalSeconds === null) need('intervalSeconds', '用于抓取时须填写间隔');
    if (s.retries === null) need('retries', '用于抓取时须填写重试次数');
  });
export type DataSourceInput = z.infer<typeof DataSourceInput>;

/** 修改时带上打开弹窗时的版本，已被别处改过的不覆盖 */
export const DataSourceUpdate = z.strictObject({ revision: z.int('版本不正确').min(1, '版本不正确').max(2_147_483_647, '版本不正确'), source: DataSourceInput });
export type DataSourceUpdate = z.infer<typeof DataSourceUpdate>;

/** 不能用来抓取的原因；可以抓取时返回 null */
export function fetchBlocker(source: Pick<DataSourceInput, 'state' | 'uses' | 'keyVariable'>, keyReady: boolean): string | null {
  if (source.state === 'to_confirm') return '待确认，不能用来抓取';
  if (source.state === 'disabled') return '已停用，不能用来抓取';
  if (!source.uses.includes('fetch')) return '用途不含抓取';
  if (source.keyVariable && !keyReady) return `服务端没有设置密钥变量 ${source.keyVariable}`;
  return null;
}
