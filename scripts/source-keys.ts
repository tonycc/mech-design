import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/** 只读入数据源的接口密钥。自行指定了 DATABASE_URL 时也要读，但不能带进同一文件里的数据库设置 */
export function loadSourceKeys(file: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!existsSync(file)) return;
  for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) if (name.startsWith('SOURCE_KEY_')) env[name] ??= value;
}
