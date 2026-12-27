// 门户的接口，由 portal.ts 启动；代码改动后整个进程重启
import type { AddressInfo } from 'node:net';
import { buildApp, connect, SECRET_VARIABLE } from '@mech-design/server';
import { approveKnowledge, correctKnowledge, createManualKnowledge, domainManager, importPatentList, publishChanges, rebuildPages, resolveTerm, reviewer, uploadFile, withdraw, withRecords } from '@mech-design/wiki-compiler';

const { db } = connect();
// 记录所在的目录由 portal.ts 指明；没有指明时不能改动用语和更正知识，免得写错地方
const root = process.env.LIBRARY_ROOT;
const runsJobs = process.env.RUNS_JOBS === '1';
// 改代码后会重启接口，可能正好打断发布，马上还原
if (root) void withRecords({ db, root }, async () => {}, 10_000).catch((e: Error) => console.error(e.message));
// 只允许本机访问
const app = buildApp({
  db,
  collection: true,
  runsJobs,
  modelSecret: process.env[SECRET_VARIABLE],
  sessionCookie: `mech_session_${process.env.PORTAL_PORT ?? '0'}`,
  ...(root
    ? {
        reviewer: reviewer({ db, root, runsJobs }),
        resolveTerm: (id, decision, handler) => resolveTerm({ db, root }, id, decision, handler),
        uploadFile: (input) => uploadFile({ db, root, runsJobs }, input),
        importPatentList: (input) => importPatentList({ db, root, runsJobs }, input),
        correctKnowledge: (reportId, input, handler) => correctKnowledge({ db, root }, reportId, input, handler),
        domainManager: domainManager({ db, root }),
        publisher: {
          approve: (recordId, input, handler) => approveKnowledge({ db, root }, recordId, input, handler),
          publish: (checksum, handler) => publishChanges({ db, root }, checksum, handler),
          withdraw: (id) => withdraw({ db, root }, id),
          rebuild: () => rebuildPages({ db, root }),
        },
        createManualKnowledge: (input) => createManualKnowledge({ db, root }, input),
      }
    : {}),
});
await app.listen({ host: '127.0.0.1', port: 0 });
// 端口由系统分配，每次启动都不同
process.send?.((app.server.address() as AddressInfo).port);
// 门户被强行结束时跟着退出，不留在后台
process.on('disconnect', () => process.exit());
// 按 Ctrl+C 时由 portal.ts 统一结束
process.on('SIGINT', () => {});
