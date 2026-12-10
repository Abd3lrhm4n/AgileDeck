# Builds the OpenNext Cloudflare bundle (`apps/web/.open-next`) on Linux.
# OpenNext does not build reliably on native Windows; use `pnpm build:web:docker` there instead.
#
#   docker build -f docker/web.Dockerfile --target artifact \
#     --build-arg NEXT_PUBLIC_REALTIME_URL=https://realtime.example.com \
#     --output type=local,dest=apps/web/.open-next .

FROM node:24-bookworm-slim AS build

ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1 \
    WRANGLER_SEND_METRICS=false

RUN npm install --global pnpm@12.23.0

WORKDIR /repo

# Manifests first so the dependency layer is cached until the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/realtime/package.json apps/realtime/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter "@scrum-poker/web..."

COPY packages/contracts packages/contracts
COPY apps/web apps/web

# Inlined into the client bundle and the CSP at build time.
ARG NEXT_PUBLIC_REALTIME_URL
RUN test -n "$NEXT_PUBLIC_REALTIME_URL" || { echo "NEXT_PUBLIC_REALTIME_URL build argument is required" >&2; exit 1; }
ENV NEXT_PUBLIC_REALTIME_URL=$NEXT_PUBLIC_REALTIME_URL

# pnpm symlinks inside the bundle are dereferenced: Windows cannot create symlinks when the
# artifact is exported there without elevated privileges.
RUN pnpm --filter @scrum-poker/web exec opennextjs-cloudflare build \
 && cp -RL apps/web/.open-next /open-next

FROM scratch AS artifact
COPY --from=build /open-next /
