# Nventra Control Center web UI (Next.js: staff dashboard + customer portal).
# Built from the MONOREPO ROOT context (workspace package @nventra/types):
#   docker build -f apps/control/Dockerfile .
# Never part of the POS compose file or CasaOS; see docs/CONTROL-DEPLOY.md.

ARG NODE_ALPINE_IMAGE=node:22-alpine3.22
FROM ${NODE_ALPINE_IMAGE} AS base
RUN corepack enable
WORKDIR /repo

FROM base AS deps
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/control/package.json apps/control/package.json
COPY apps/control-api/package.json apps/control-api/package.json
COPY packages/types/package.json packages/types/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN pnpm install --frozen-lockfile --filter @nventra/control...

# CONTROL_API_ORIGIN is a BUILD arg: Next bakes rewrite destinations into the
# routes manifest at build time. next.config.mjs only accepts https, or http on
# loopback or the compose service name `control-api`. The default below is for
# a standalone loopback build; deploy/control/docker-compose.yml passes
# http://control-api:4002 as the build arg.
FROM deps AS builder
ARG CONTROL_API_ORIGIN=http://127.0.0.1:4002
ENV CONTROL_API_ORIGIN=${CONTROL_API_ORIGIN} \
    NEXT_TELEMETRY_DISABLED=1
COPY packages/types packages/types
COPY packages/ui packages/ui
COPY apps/control apps/control
RUN pnpm --filter @nventra/types build
RUN pnpm --filter @nventra/control build

FROM ${NODE_ALPINE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    CONTROL_WEB_PORT=3002
WORKDIR /repo
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/packages/types/dist ./packages/types/dist
COPY --from=builder /repo/packages/types/package.json ./packages/types/package.json
COPY --from=builder /repo/packages/ui ./packages/ui
COPY --from=builder /repo/packages/types/node_modules ./packages/types/node_modules
COPY --from=builder /repo/apps/control/node_modules ./apps/control/node_modules
COPY --from=builder /repo/apps/control/.next ./apps/control/.next
COPY --from=builder /repo/apps/control/package.json ./apps/control/package.json
COPY --from=builder /repo/apps/control/next.config.mjs ./apps/control/next.config.mjs
COPY --from=builder /repo/apps/control/api-upstream.mjs ./apps/control/api-upstream.mjs
WORKDIR /repo/apps/control
USER node
EXPOSE 3002
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.CONTROL_WEB_PORT+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["sh", "-c", "exec node_modules/.bin/next start -H 0.0.0.0 -p \"$CONTROL_WEB_PORT\""]
