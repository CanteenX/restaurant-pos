# Nventra Control Center: web + API in ONE image for the combined Render free
# service (deploy/control/render.yaml). Built from the MONOREPO ROOT context:
#   docker build -f deploy/control/render.Dockerfile .
# The last stage, `render`, is what Render builds (blueprints cannot pick a
# target). deploy/control/supervisor.mjs runs control-api on 127.0.0.1:4002
# (never reachable from outside the container) and Next.js on $PORT.
# The compose stack keeps using apps/control/Dockerfile and
# apps/control-api/Dockerfile; this file is only for the combined service.

ARG NODE_ALPINE_IMAGE=node:22-alpine3.22
FROM ${NODE_ALPINE_IMAGE} AS base
RUN corepack enable
WORKDIR /repo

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
RUN pnpm install --frozen-lockfile --filter @nventra/control... --filter @nventra/control-api...

# The rewrite destination is baked in at build time; the supervisor sets the
# same loopback upstream at run time for proxy.ts.
FROM deps AS builder
ENV CONTROL_API_UPSTREAM=http://127.0.0.1:4002 \
    NEXT_TELEMETRY_DISABLED=1
COPY packages/types packages/types
COPY packages/ui packages/ui
COPY apps/control-api apps/control-api
COPY apps/control apps/control
RUN pnpm --filter @nventra/types build
RUN pnpm --filter @nventra/control-api build
RUN pnpm --filter @nventra/control build

# Keeps the workspace directory depth: pnpm's node_modules entries are
# relative symlinks into /repo/node_modules/.pnpm.
FROM ${NODE_ALPINE_IMAGE} AS render
# tini is PID 1: it reaps orphaned grandchildren and forwards signals to the supervisor.
RUN apk add --no-cache openssl tini
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    CHECKPOINT_DISABLE=1 \
    PORT=10000 \
    CONTROL_API_UPSTREAM=http://127.0.0.1:4002
WORKDIR /repo
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/packages/types/dist ./packages/types/dist
COPY --from=builder /repo/packages/types/package.json ./packages/types/package.json
COPY --from=builder /repo/packages/ui ./packages/ui
COPY --from=builder /repo/packages/types/node_modules ./packages/types/node_modules
COPY --from=builder /repo/apps/control-api/node_modules ./apps/control-api/node_modules
COPY --from=builder /repo/apps/control-api/dist ./apps/control-api/dist
COPY --from=builder /repo/apps/control-api/prisma ./apps/control-api/prisma
COPY --from=builder /repo/apps/control-api/package.json ./apps/control-api/package.json
COPY --from=builder /repo/apps/control/node_modules ./apps/control/node_modules
COPY --from=builder /repo/apps/control/.next ./apps/control/.next
COPY --from=builder /repo/apps/control/package.json ./apps/control/package.json
COPY --from=builder /repo/apps/control/next.config.mjs ./apps/control/next.config.mjs
COPY --from=builder /repo/apps/control/api-upstream.mjs ./apps/control/api-upstream.mjs
COPY deploy/control/supervisor.mjs ./deploy/control/supervisor.mjs
USER node
EXPOSE 10000
HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/control/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "/repo/deploy/control/supervisor.mjs"]
