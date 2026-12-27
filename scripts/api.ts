// 开发环境里门户的接口，由 portal.ts 启动；代码改动后整个进程重启
import type { AddressInfo } from 'node:net';
import { connect } from '@mech-design/server';
import { withRecords } from '@mech-design/wiki-compiler';
import { portalApp } from './portal-app.ts';

const { db } = connect();
// 记录所在的目录由 portal.ts 指明
const root = process.env.LIBRARY_ROOT;
// 改代码后会重启接口，可能正好打断发布，马上还原
if (root) void withRecords({ db, root }, async () => {}, 10_000).catch((e: Error) => console.error(e.message));
// 只允许本机访问
const app = portalApp({ db, root, runsJobs: process.env.RUNS_JOBS === '1', sessionCookie: `mech_session_${process.env.PORTAL_PORT ?? '0'}` });
await app.listen({ host: '127.0.0.1', port: 0 });
// 端口由系统分配，每次启动都不同
process.send?.((app.server.address() as AddressInfo).port);
// 门户被强行结束时跟着退出，不留在后台
process.on('disconnect', () => process.exit());
// 按 Ctrl+C 时由 portal.ts 统一结束
process.on('SIGINT', () => {});
