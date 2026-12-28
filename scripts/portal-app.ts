// 组装门户的接口：开发环境的 api.ts 和安装后的 serve.ts 共用
import { buildApp, type Db, SECRET_VARIABLE } from '@mech-design/server';
import { approveKnowledge, correctKnowledge, createManualKnowledge, domainManager, importPatentList, publishChanges, rebuildPages, registerCheck, registerCoverage, resolveTerm, reviewer, uploadFile, withdraw } from '@mech-design/wiki-compiler';

type Options = Pick<Parameters<typeof buildApp>[0], 'webRoot' | 'sessionCookie' | 'setup' | 'https'>;

/** 没有指明记录所在的目录时，不能改动用语和更正知识，免得写错地方 */
export const portalApp = ({ db, root, runsJobs, ...rest }: Options & { db: Db; root: string | undefined; runsJobs: boolean }) => buildApp({
  db,
  collection: true,
  runsJobs,
  modelSecret: process.env[SECRET_VARIABLE],
  ...rest,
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
          registerCoverage: (input, handler) => registerCoverage({ db, root }, input, handler),
          registerCheck: (docId, input, handler) => registerCheck({ db, root }, docId, input, handler),
          rebuild: () => rebuildPages({ db, root }),
        },
        createManualKnowledge: (input) => createManualKnowledge({ db, root }, input),
      }
    : {}),
});
