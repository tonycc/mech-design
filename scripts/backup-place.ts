// 安装后的备份设置，来自安装目录的 .env。开发环境没有设 BACKUP_STORE，不备份
import type { BackupPlace } from '@mech-design/wiki-compiler';

/** 恢复时沿用的设置。数据库密码恢复时重新生成，不用保存 */
const KEPT = ['HTTP_HOST', 'HTTP_PORT', 'DATA_DIR', 'BACKUP_KEEP_DAYS', 'OUTBOUND_PROXY', 'OUTBOUND_NO_PROXY', 'TZ', 'MODEL_KEY_SECRET'];

export function backupPlace(): BackupPlace | undefined {
  const { BACKUP_STORE: dir, TLS_DIR: certs, DATABASE_URL: databaseUrl = '', BACKUP_KEEP_DAYS, MECH_VERSION: version = 'dev' } = process.env;
  if (!dir) return undefined;
  return { dir, certs, databaseUrl, keepDays: Number(BACKUP_KEEP_DAYS) || 30, version, settings: Object.fromEntries(KEPT.map((k) => [k, process.env[k] ?? ''])) };
}
