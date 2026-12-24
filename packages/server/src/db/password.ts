import { randomBytes, scrypt, type ScryptOptions, timingSafeEqual } from 'node:crypto';

const COST = { N: 2 ** 15, r: 8, p: 3 };
const SIZE = 32;

const derive = (password: string, salt: Buffer, { N, r, p }: typeof COST) =>
  new Promise<Buffer>((resolve, reject) => {
    // 默认的内存上限刚好不够，按参数另算
    const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
    scrypt(password, salt, SIZE, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
const encode = (cost: typeof COST, salt: Buffer, key: Buffer) => ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64'), key.toString('base64')].join('$');

/** 加随机盐的校验值，计算参数一起保存，以后可以调高 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return encode(COST, salt, await derive(password, salt, COST));
}

/** 没有这个账号时拿来核对，耗时与密码错误相同；值是随机的，任何密码都对不上 */
const NOBODY = encode(COST, randomBytes(16), randomBytes(SIZE));
const SAVED = /^scrypt\$(\d{1,7})\$(\d{1,2})\$(\d{1,2})\$([\w+/=]+)\$([\w+/=]+)$/;

/** saved 为空或不是本程序写的格式时一律不通过 */
export async function verifyPassword(password: string, saved: string | undefined): Promise<boolean> {
  const [, N, r, p, salt, key] = SAVED.exec(saved ?? '') ?? SAVED.exec(NOBODY)!;
  const expected = Buffer.from(key!, 'base64');
  const actual = await derive(password, Buffer.from(salt!, 'base64'), { N: Number(N), r: Number(r), p: Number(p) });
  return expected.length === SIZE && timingSafeEqual(actual, expected);
}

/** 由程序生成的密码，便于抄写和双击选中 */
export const newPassword = () => randomBytes(8).toString('hex');
