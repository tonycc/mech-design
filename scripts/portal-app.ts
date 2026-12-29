// 组装门户的接口：开发环境的 api.ts 和安装后的 serve.ts 共用
import { buildApp, type Db, SECRET_VARIABLE } from '@mech-design/server';
import { approveKnowledge, compareArchive, correctKnowledge, createManualKnowledge, domainManager, exportArchive, exportState, importArchive, importPatentList, listHistory, publishChanges, recordHistory, registerCheck, registerCoverage, resolveTerm, restoreRecord, reviewer, uploadFile, withdraw } from '@mech-design/wiki-compiler';

type Options = Pick<Parameters<typeof buildApp>[0], 'webRoot' | 'sessionCookie' | 'setup' | 'https'>;

/** 没有指明原件所在的目录时，不能上传、抓取和改动记录 */
export const portalApp = ({ db, root, runsJobs, ...rest }: Options & { db: Db; root: string | undefined; runsJobs: boolean }) => buildApp({
  db,
  root,
  collection: true,
  runsJobs,
  modelSecret: process.env[SECRET_VARIABLE],
  ...rest,
  ...(root
    ? {
        reviewer: reviewer({ db, root, runsJobs }),
        resolveTerm: (id, decision, handler) => resolveTerm({ db, root }, id, decision, handler),
        uploadFile: (input, handler) => uploadFile({ db, root, runsJobs }, input, handler),
        importPatentList: (input) => importPatentList({ db, root, runsJobs }, input),
        correctKnowledge: (reportId, input, handler) => correctKnowledge({ db, root }, reportId, input, handler),
        domainManager: domainManager({ db, root }),
        publisher: {
          approve: (recordId, input, handler) => approveKnowledge({ db, root }, recordId, input, handler),
          publish: (checksum, handler) => publishChanges({ db, root }, checksum, handler),
          withdraw: (id) => withdraw({ db, root }, id),
          registerCoverage: (input, handler) => registerCoverage({ db, root }, input, handler),
          registerCheck: (docId, input, handler) => registerCheck({ db, root }, docId, input, handler),
        },
        recordKeeper: {
          list: (query) => listHistory(db, query),
          history: (kind, id) => recordHistory({ db, root }, kind, id),
          restore: (id, basis, handler) => restoreRecord({ db, root }, id, basis, handler),
          exported: () => exportState({ db }),
          export: (handler) => exportArchive({ db, root }, handler),
          compare: (data) => compareArchive({ db, root }, data),
          import: (input, handler) => importArchive({ db, root }, input, handler),
        },
        createManualKnowledge: (input, handler) => createManualKnowledge({ db, root }, input, handler),
      }
    : {}),
});
