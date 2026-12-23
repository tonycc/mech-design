// 门户的接口，由 portal.ts 启动；代码改动后整个进程重启
import { buildApp, connect } from '@mech-design/server';

const { db } = connect();
// 还没有登录，只允许本机访问
await buildApp({ db }).listen({ host: '127.0.0.1', port: Number(process.env.API_PORT) });
process.send?.('ready');
// 门户被强行结束时跟着退出，不留在后台
process.on('disconnect', () => process.exit());
// 按 Ctrl+C 时由 portal.ts 统一结束
process.on('SIGINT', () => {});
