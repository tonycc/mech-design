// 门户的接口，由 portal.ts 启动；代码改动后整个进程重启
import type { AddressInfo } from 'node:net';
import { buildApp, connect } from '@mech-design/server';

const { db } = connect();
// 还没有登录，只允许本机访问
const app = buildApp({ db, collection: true });
await app.listen({ host: '127.0.0.1', port: 0 });
// 端口由系统分配，每次启动都不同
process.send?.((app.server.address() as AddressInfo).port);
// 门户被强行结束时跟着退出，不留在后台
process.on('disconnect', () => process.exit());
// 按 Ctrl+C 时由 portal.ts 统一结束
process.on('SIGINT', () => {});
