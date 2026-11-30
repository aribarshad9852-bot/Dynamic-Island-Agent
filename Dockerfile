# syntax=docker/dockerfile:1
# ============================================================
#  Agent Island — one-command demo image
#
#  Build + run:   docker compose up --build
#  Then open:     http://localhost:8080
#
#  Serves the real island UI + full state gallery + settings page
#  (browser mode: the deterministic in-page mock daemon drives tasks,
#  so every state is interactive — no API key, no Windows needed).
#  The Windows desktop shell (.exe / MSI / NSIS) is built from the same
#  sources; see docs/INSTALL.md and README.md.
# ============================================================

FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable

# Install workspace dependencies first (layer cache: code changes don't
# re-download packages).
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY apps/daemon/package.json apps/daemon/
COPY apps/island/package.json apps/island/
RUN pnpm install --frozen-lockfile

# Build the whole workspace (contracts → core → daemon → island UI).
COPY . .
RUN pnpm --filter @agent-island/island exec tsc -p tsconfig.json --noEmit && pnpm -r build

FROM nginx:alpine AS serve
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/island/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget -qO- http://localhost:8080/ >/dev/null || exit 1
