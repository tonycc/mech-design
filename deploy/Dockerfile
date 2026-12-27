# 门户和后台任务共用的镜像，只含程序，不含知识和测试数据
FROM node:22.24.0-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN npm install -g pnpm@11.7.0 && npm cache clean --force
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY packages/shared/package.json packages/shared/
COPY packages/web/package.json packages/web/
COPY packages/wiki-compiler/package.json packages/wiki-compiler/

FROM base AS web
RUN pnpm install --frozen-lockfile
COPY packages packages
RUN pnpm --filter @mech-design/web build

FROM base AS program
# 运行时不去类型以外的编译，所以源文件照原样放进来
RUN pnpm install --prod --frozen-lockfile --filter mech-design --filter @mech-design/server --filter @mech-design/wiki-compiler --filter @mech-design/shared

FROM node:22.24.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1 HOME=/tmp
COPY --from=program /app ./
COPY LICENSE* NOTICE* ./
COPY packages packages
COPY scripts scripts
COPY deploy/server deploy/server
COPY --from=web /app/packages/web/dist packages/web/dist
ARG VERSION=dev
ENV MECH_VERSION=$VERSION
USER node
EXPOSE 8080
CMD ["node", "scripts/serve.ts"]
