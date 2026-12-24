import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { UserError } from '../db/client.ts';

/** 加密密钥用的主密钥，只放在服务端环境变量里 */
export const SECRET_VARIABLE = 'MODEL_KEY_SECRET';
export const newSecret = () => randomBytes(32).toString('hex');
export const isSecret = (value: string | undefined): value is string => /^[0-9a-f]{64}$/i.test(value ?? '');

export function seal(key: string, secret: string | undefined): string {
  if (!isSecret(secret)) throw new UserError(`没有保存：服务端没有设置 ${SECRET_VARIABLE}，或不是 64 位十六进制，不能加密密钥。请在启动门户的环境里设置后重启`);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), iv);
  const data = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

/** 主密钥换过、丢失或内容损坏时返回 null */
export function unseal(sealed: string, secret: string | undefined): string | null {
  if (!isSecret(secret)) return null;
  const bytes = Buffer.from(sealed, 'base64');
  if (bytes.length < 28) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
