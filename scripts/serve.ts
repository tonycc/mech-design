// 安装后的门户：建表、打开页面和接口。后台任务另由 jobs.ts 运行。出错就退出，由 Docker 重新启动
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appliedMigrations, connect, isNewer, isTooOld, TOO_OLD, migrateAll } from '@mech-design/server';
import { openAtStart } from './open-at-start.ts';
import { useProxy } from './outbound.ts';
import { portalApp } from './portal-app.ts';

const root = process.env.LIBRARY_ROOT;
if (!root) throw new Error('没有设置 LIBRARY_ROOT，即原件所在的目录');
const webRoot = fileURLToPath(new URL('../packages/web/dist', import.meta.url));
if (!existsSync(join(webRoot, 'index.html'))) throw new Error('没有页面文件，请先运行 pnpm --filter @mech-design/web build');
const certs = process.env.TLS_DIR;
const https = certs && existsSync(join(certs, 'fullchain.pem')) ? { cert: readFileSync(join(certs, 'fullchain.pem')), key: readFileSync(join(certs, 'privkey.pem')) } : undefined;

useProxy();
mkdirSync(root, { recursive: true });
const { db, close } = connect();
const applied = await appliedMigrations(db);
if (isTooOld(applied)) throw new Error(TOO_OLD);
if (isNewer(applied)) throw new Error('现有的数据来自更新的版本，这一版程序不能使用。请安装那一版或更新的版本');
await migrateAll(db, { collection: true });
if (!(await openAtStart({ db, root }))) {
  await close();
  process.exit(1);
}
const app = portalApp({ db, root, runsJobs: true, setup: true, webRoot, https, ...(process.env.SESSION_COOKIE ? { sessionCookie: process.env.SESSION_COOKIE } : {}) });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 8080) });
console.log('门户已启动');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // 第三方工具可能一直连着，不等它们
    setTimeout(() => process.exit(), 5_000).unref();
    void app.close().then(close).finally(() => process.exit());
  });
}
