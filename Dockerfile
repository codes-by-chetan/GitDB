# Multi-stage production Dockerfile for GitDB (@gitdb/server + @gitdb/admin)

FROM node:22-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable

WORKDIR /workspace

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc tsconfig.base.json tsconfig.json ./
COPY packages/schema/package.json ./packages/schema/
COPY packages/core/package.json ./packages/core/
COPY packages/provider-github/package.json ./packages/provider-github/
COPY packages/provider-local-git/package.json ./packages/provider-local-git/
COPY packages/client/package.json ./packages/client/
COPY apps/server/package.json ./apps/server/
COPY apps/admin/package.json ./apps/admin/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps

RUN pnpm run build
RUN pnpm --filter @gitdb/server --prod deploy /app/deploy

FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*

RUN groupadd --system gitdb && useradd --system --gid gitdb --create-home gitdb

WORKDIR /app

COPY --from=builder --chown=gitdb:gitdb /app/deploy /app
COPY --from=builder --chown=gitdb:gitdb /workspace/apps/admin/dist /app/admin-dist

RUN mkdir -p /var/lib/gitdb && chown -R gitdb:gitdb /var/lib/gitdb

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV GITDB_ADMIN_DIST_DIR=/app/admin-dist
ENV GITDB_DATA_DIR=/var/lib/gitdb

USER gitdb

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health/live').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/dist/launcher.js"]
