import { appendFileSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { isSecret, newSecret, SECRET_VARIABLE } from '@mech-design/server';

/** 环境文件里没有主密钥时新建一个，其余内容不动；返回是否新建 */
export function ensureModelSecret(file: string): boolean {
  const text = readFileSync(file, 'utf8');
  const value = parseEnv(text)[SECRET_VARIABLE];
  if (value) {
    if (!isSecret(value)) throw new Error(`deploy/.env 里的 ${SECRET_VARIABLE} 不是 64 位十六进制，请改回原来的；找不回时删掉这一行，重新启动后再到“大模型”页重新填写密钥`);
    return false;
  }
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${SECRET_VARIABLE}=${newSecret()}\n`);
  return true;
}
