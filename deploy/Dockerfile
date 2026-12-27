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
RUN pnpm --filter @mech-design/web build && chmod -R a+rX packages/web/dist

FROM base AS program
# 运行时不去类型以外的编译，所以源文件照原样放进来
RUN pnpm install --prod --frozen-lockfile --filter mech-design --filter @mech-design/server --filter @mech-design/wiki-compiler --filter @mech-design/shared

# 服务器上取得的源代码可能只有自己能读，容器里换了用户，要放开
COPY LICENSE* NOTICE* ./
COPY packages packages
COPY scripts scripts
COPY deploy/server deploy/server
RUN chmod a+rX . ./*.* NOTICE && chmod -R a+rX packages scripts deploy

FROM node:22.24.0-bookworm-slim
# 没有嵌入字体的中文 PDF 画成图片时要用中文字体。备份用的 pg_dump 要和数据库同一版本，系统自带的旧，从 PostgreSQL 官方取
ADD --chmod=644 https://www.postgresql.org/media/keys/ACCC4CF8.asc /usr/share/keyrings/postgresql.asc
RUN echo 'deb [signed-by=/usr/share/keyrings/postgresql.asc] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main' >/etc/apt/sources.list.d/postgresql.list \
  && apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk postgresql-client-16 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1 HOME=/tmp
COPY --from=program /app ./
COPY --from=web /app/packages/web/dist packages/web/dist
ARG VERSION=dev
ENV MECH_VERSION=$VERSION
USER node
EXPOSE 8080
CMD ["node", "scripts/serve.ts"]
