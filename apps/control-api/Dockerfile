# Nventra Control Center API (NestJS). Built from the MONOREPO ROOT context
# because it depends on the workspace package @nventra/types:
#   docker build -f apps/control-api/Dockerfile --target runtime .
# Control is operated by the vendor only. It is never part of the POS
# docker-compose.yml or the CasaOS bundle; see docs/CONTROL-DEPLOY.md.
#
# Targets
#   runtime  API, owner-run provisioning command and the one-shot mail job
#            (no psql, no shell tooling beyond Alpine's busybox).
#   migrate  runtime + psql. Applies prisma migrations and operator/*.sql
#            grants as the schema owner (deploy/control/bootstrap.sh).

# Same Alpine release as the POS images (postgresql16-client lives in 3.22).
ARG NODE_ALPINE_IMAGE=node:22-alpine3.22
FROM ${NODE_ALPINE_IMAGE} AS base
RUN corepack enable
WORKDIR /repo

# --- deps: every workspace manifest must be visible so the frozen lockfile
# validates; --filter then installs only the Control API and its deps. ---
FROM base AS deps
# bcrypt ships musl prebuilds; the toolchain is only the node-gyp fallback.
RUN apk add --no-cache openssl python3 make g++
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/control/package.json apps/control/package.json
COPY apps/control-api/package.json apps/control-api/package.json
COPY packages/types/package.json packages/types/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN pnpm install --frozen-lockfile --filter @nventra/control-api...

# --- builder: shared types, Prisma client, tsc ---
FROM deps AS builder
COPY packages/types packages/types
COPY apps/control-api apps/control-api
RUN pnpm --filter @nventra/types build
RUN pnpm --filter @nventra/control-api build

# --- runtime ---
# Keeps the workspace directory depth (/repo/apps/control-api): pnpm's
# node_modules entries are relative symlinks into /repo/node_modules/.pnpm.
FROM ${NODE_ALPINE_IMAGE} AS runtime
RUN apk add --no-cache openssl
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    CONTROL_API_PORT=4002
WORKDIR /repo
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/packages/types/dist ./packages/types/dist
COPY --from=builder /repo/packages/types/package.json ./packages/types/package.json
COPY --from=builder /repo/packages/types/node_modules ./packages/types/node_modules
COPY --from=builder /repo/apps/control-api/node_modules ./apps/control-api/node_modules
COPY --from=builder /repo/apps/control-api/dist ./apps/control-api/dist
COPY --from=builder /repo/apps/control-api/prisma ./apps/control-api/prisma
COPY --from=builder /repo/apps/control-api/operator ./apps/control-api/operator
COPY --from=builder /repo/apps/control-api/package.json ./apps/control-api/package.json
WORKDIR /repo/apps/control-api
USER node
EXPOSE 4002
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.CONTROL_API_PORT+'/api/control/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

# --- migrate: schema owner tooling ---
FROM runtime AS migrate
USER root
# Match the postgres:16 server; psql is the only addition.
RUN apk add --no-cache postgresql16-client
COPY deploy/control/bootstrap.sh /usr/local/bin/control-bootstrap
USER node
HEALTHCHECK NONE
CMD ["sh", "/usr/local/bin/control-bootstrap"]

# --- cloud: default (last) stage ---
# Platforms that cannot pick a build target (Render blueprints) build the LAST
# stage, so it must be the API itself, never the migrate tooling above.
# Same image as `runtime`.
FROM runtime AS cloud
