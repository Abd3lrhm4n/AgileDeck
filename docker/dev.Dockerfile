FROM node:24-bookworm-slim

ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1 \
    WRANGLER_SEND_METRICS=false

RUN npm install --global pnpm@12.23.0
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/realtime/package.json apps/realtime/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile